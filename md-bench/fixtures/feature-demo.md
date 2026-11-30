# MarkEditor 功能验证文档

这是第一段普通文字，用来测试**粗体**、*斜体*、`行内代码`、[链接](https://example.com) 与 ~~删除线~~。

## 代码高亮

```rust
fn main() {
    let x: u32 = 42;
    println!("hello {}", x);
}
```

```python
def greet(name):
    return f"hi {name}"
```

```javascript
const a = [1, 2, 3].map((n) => n * 2);
```

## 数学公式

行内公式 $E = mc^2$ 与 $\sum_{i=1}^{n} i = \frac{n(n+1)}{2}$。

块级公式：

$$
\int_0^\infty e^{-x^2} dx = \frac{\sqrt{\pi}}{2}
$$

## Mermaid 图表

```mermaid
graph TD
  A[开始] --> B{判断}
  B -->|是| C[处理]
  B -->|否| D[跳过]
  C --> E[结束]
  D --> E
```

## 表格

| 名称 | 类型 | 说明 |
| --- | --- | --- |
| 搜索 | M6.1 | 全文搜索 |
| 大纲 | M6.2 | 标题列表 |

## 列表

- 第一项
- 第二项
  - 嵌套项
- [ ] 未完成任务
- [x] 已完成任务

## 引用

> 这是一段引用。
> 第二行。

> [!NOTE]
> 这是一个提示块（如果渲染器支持的话）。

## 脚注

脚注引用[^1] 与另一个[^note]。

[^1]: 脚注一的内容。

[^note]: 脚注二的内容。

## 图片

下面应该有一张图：

![示例图](images/demo.png)

## 可搜索的目标词

needle-in-a-haystack 出现在这里以便全文搜索验证。

第二处 needle 也在。

### 三级标题

最后一段普通文字。
