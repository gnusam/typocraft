//! 打开文件 → 建块索引 → **按需**渲染块。
//!
//! M1 的前提：打开时不能把整篇渲染出来（实测 2.6 MB 全量渲染要 79.6 ms Rust
//! + 523 ms 首次布局），所以这里只做「读文件 + 建块索引」，块 HTML 由前端
//! 按视口范围来取。
//!
//! M2 起这里多了一件事：文档要能被编辑，所以持有的是 `Editor`
//! （源码 + 块索引 + 撤销栈），不是只读的 `Document`。

use serde::Serialize;

use crate::doc::blocks::BlockMeta;
use crate::doc::edit::Editor;

/// 块类型编码搬到 `doc::blocks::kind` 了，这里转出一下保持调用点不变。
pub use crate::doc::blocks::kind;

/// 打开后的文档概览。
#[derive(Serialize)]
pub struct DocMeta {
    pub path: String,
    pub byte_len: u64,
    pub block_count: u32,
    pub blocks: Vec<BlockMeta>,
}

/// 已打开的文档：源码 + 块索引 + 撤销栈。
pub struct DocSession {
    pub path: String,
    pub editor: Editor,
}

impl DocSession {
    pub fn open(path: &str) -> Result<Self, String> {
        let bytes = std::fs::read(path).map_err(|e| format!("读取 {path} 失败：{e}"))?;
        let text = String::from_utf8(bytes).map_err(|_| format!("{path} 不是合法的 UTF-8"))?;
        Ok(Self {
            path: path.to_string(),
            editor: Editor::new(&text),
        })
    }

    /// **新建的空文档**（还没存过盘，路径为空）。
    ///
    /// 存盘走 `save_as`（另存为）——没有路径就没法"原样写回"。
    pub fn empty() -> Self {
        Self {
            path: String::new(),
            editor: Editor::new(""),
        }
    }

    /// 文档标题（文件名；没存过盘就是"未命名"）。
    pub fn title(&self) -> String {
        if self.path.is_empty() {
            return "未命名".to_string();
        }
        std::path::Path::new(&self.path)
            .file_name()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_else(|| self.path.clone())
    }

    /// 块元数据（前端算高度用）。
    pub fn meta(&self) -> DocMeta {
        DocMeta {
            path: self.path.clone(),
            byte_len: self.editor.doc.len() as u64,
            block_count: self.editor.index.len() as u32,
            blocks: self.editor.meta_all(),
        }
    }

    /// 渲染 `[from, from + count)` 区间的块。
    pub fn blocks_html(&self, from: usize, count: usize) -> Vec<String> {
        self.editor.blocks_html(from, count)
    }

    /// **原样写回磁盘**（Model B：磁盘上的字节就是内存里这段文本）。
    ///
    /// 不做任何行尾转换、不重排格式 → 没改过的文件写回去后 `git diff` 为空。
    pub fn save(&self) -> Result<(), String> {
        std::fs::write(&self.path, self.editor.doc.text().as_bytes())
            .map_err(|e| format!("写入 {} 失败：{e}", self.path))
    }

    /// 另存为：写到新路径，并把当前文档的归属路径换过去。
    pub fn save_as(&mut self, path: &str) -> Result<(), String> {
        std::fs::write(path, self.editor.doc.text().as_bytes())
            .map_err(|e| format!("写入 {path} 失败：{e}"))?;
        self.path = path.to_string();
        Ok(())
    }
}

/// 从命令行参数里挑出真实存在的文件路径。
///
/// Windows/Linux 双击 .md 打开本应用时，路径就在 argv 里（M0.10）。
pub fn paths_in_args(args: &[String]) -> Vec<String> {
    args.iter()
        .skip(1)
        .filter(|a| std::path::Path::new(a).is_file())
        .cloned()
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn 打开后能按需渲染指定区间的块() {
        let p = std::env::temp_dir().join("md_editor_files_test.md");
        std::fs::write(&p, "# 标题\n\n正文 **粗体**\n\n- 项一\n- 项二\n").unwrap();
        let s = DocSession::open(p.to_str().unwrap()).unwrap();
        let meta = s.meta();
        assert_eq!(meta.block_count, 3);
        assert_eq!(meta.blocks[0].kind, kind::H1);
        assert_eq!(meta.blocks[1].kind, kind::PARAGRAPH);
        assert_eq!(meta.blocks[2].kind, kind::LIST);
        assert_eq!(meta.blocks[1].lines, 1);
        assert!(meta.blocks[1].chars > 0);
        // 块的全局 UTF-16 起点：第 2 块在 "# 标题\n\n" 之后
        assert_eq!(meta.blocks[0].u16_start, 0);
        assert_eq!(meta.blocks[1].u16_start, "# 标题\n\n".chars().count() as u32);

        // 按需渲染：只取第 2 块
        let htmls = s.blocks_html(1, 1);
        assert_eq!(htmls.len(), 1);
        assert!(htmls[0].contains("data-src="));
        assert!(htmls[0].contains("粗体"));

        // 越界要夹住，不能 panic
        assert_eq!(s.blocks_html(99, 5).len(), 0);
        assert_eq!(s.blocks_html(2, 99).len(), 1);
        let _ = std::fs::remove_file(&p);
    }

    #[test]
    fn 读不存在的文件报错而不是崩() {
        assert!(DocSession::open("definitely-not-here-12345.md").is_err());
    }

    /// M0.6：保存是**原样写回**——没改过的文件写回去后字节一模一样。
    #[test]
    fn 保存是原样写回() {
        let p = std::env::temp_dir().join("md_editor_save_test.md");
        let orig = "# 标题\r\n\r\n正文 **粗体**\r\n";
        std::fs::write(&p, orig).unwrap();
        let mut s = DocSession::open(p.to_str().unwrap()).unwrap();

        // 没改过 → 写回去字节不变
        s.save().unwrap();
        assert_eq!(std::fs::read(&p).unwrap(), orig.as_bytes(), "未改动却写坏了文件");

        // 改一个字 → 写回去只有那一处变了（行尾仍是 CRLF）
        // 注意：`edit` 收的是**全局 UTF-16** 偏移，不是字节偏移（"标题"是中文，两者不等）。
        let at = orig.find("正文").unwrap();
        let u16 = s.editor.doc.byte_to_utf16(at) as u32;
        s.editor.edit(u16, u16, "新");
        s.save().unwrap();
        let after = std::fs::read_to_string(&p).unwrap();
        assert!(after.starts_with("# 标题\r\n\r\n新正文"), "写回内容不对：{after:?}");
        assert!(after.contains("\r\n"), "行尾风格被改了：{after:?}");

        // 另存为：内容写到新路径，归属路径换过去
        let p2 = std::env::temp_dir().join("md_editor_save_test2.md");
        s.save_as(p2.to_str().unwrap()).unwrap();
        assert_eq!(s.path, p2.to_str().unwrap());
        assert_eq!(std::fs::read_to_string(&p2).unwrap(), after);

        let _ = std::fs::remove_file(&p);
        let _ = std::fs::remove_file(&p2);
    }
}
