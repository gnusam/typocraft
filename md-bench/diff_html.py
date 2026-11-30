import sys, difflib, io

a_path, b_path = sys.argv[1], sys.argv[2]
a = io.open(a_path, encoding="utf-8").read().splitlines()
b = io.open(b_path, encoding="utf-8").read().splitlines()

print(f"comrak   lines: {len(a)}")
print(f"pulldown lines: {len(b)}")

diff = list(difflib.unified_diff(a, b, "comrak", "pulldown", lineterm="", n=1))
print(f"diff hunks lines: {len(diff)}")
print("-" * 70)
for line in diff[:120]:
    print(line)
