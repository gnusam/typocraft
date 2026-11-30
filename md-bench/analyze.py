import io, re, difflib

a = io.open("md-bench/dump/comrak.html", encoding="utf-8").read()
b = io.open("md-bench/dump/pulldown.html", encoding="utf-8").read()

# 1) 找到 comrak 里唯一的 <ol> 区域，看 pulldown 对应位置是什么
i = a.find("<ol>")
print("=== comrak <ol> 区域 ===")
print(a[i:i + 700])
print()

# 2) 归一化：去标签、去空白，比较纯文本内容
def text_of(s):
    s = re.sub(r"<[^>]+>", "\n", s)
    s = re.sub(r"\s+", "", s)
    return s

ta, tb = text_of(a), text_of(b)
print(f"纯文本长度: comrak {len(ta)} / pulldown {len(tb)} / 偏差 {abs(len(ta)-len(tb))/max(len(ta),1)*100:.3f}%")
print(f"纯文本内容是否完全相同: {ta == tb}")
print()

# 3) 找出纯文本的首个差异点
if ta != tb:
    for k in range(min(len(ta), len(tb))):
        if ta[k] != tb[k]:
            print(f"首个纯文本差异在第 {k} 字符")
            print(f"  comrak   : ...{ta[max(0,k-60):k+60]}...")
            print(f"  pulldown : ...{tb[max(0,k-60):k+60]}...")
            break
print()

# 4) 结构差异：只看标签序列
def tags_of(s):
    return re.findall(r"<(\w+)", s)

ga, gb = tags_of(a), tags_of(b)
print(f"标签序列长度: comrak {len(ga)} / pulldown {len(gb)}")
sm = difflib.SequenceMatcher(None, ga, gb, autojunk=False)
print("标签序列相似度: %.4f" % sm.ratio())
print()
print("=== 标签序列差异（前 10 处）===")
shown = 0
for op, i1, i2, j1, j2 in sm.get_opcodes():
    if op == "equal":
        continue
    print(f"  {op:<8} comrak[{i1}:{i2}]={ga[i1:i2][:12]}  pulldown[{j1}:{j2}]={gb[j1:j2][:12]}")
    shown += 1
    if shown >= 10:
        break
