"""For each colour token, tally which CSS property consumes it (text vs background vs border/other).
python3 -I docs/research/dark-mode-spike/inventory-roles.py <root>"""
import re,subprocess,sys,os,collections
root=sys.argv[1]
fs=[f for f in subprocess.run(["git","-C",root,"ls-files","src"],stdout=subprocess.PIPE,universal_newlines=True).stdout.split()
    if re.search(r"\.(tsx?|jsx?)$",f) and ".test." not in f and "__tests__" not in f and "/ui/" not in f and "prototypes/" not in f]
# Each var(--token) is attributed to the nearest property or prop name before
# it: `color: …`, `background: cond ? "var(--a)" : "var(--b)"` (both
# branches), JSX `bg="var(--x)"` and `color={on ? … : …}`, and the Pill and
# status-map keys `fg`/`bg`/`bd`. Comparisons and arrows (`===`, `=>`) are not
# assignments.
tok=re.compile(r"var\(--((?:theme|color|surface|text-|border|link)[a-z0-9-]*)")
assign=re.compile(r"([A-Za-z]+)\s*(?::|(?<![=!<>])=(?![=>]))")
def role(p):
    p=p.lower()
    if p in("color","fg","textcolor"): return "fg"
    if p.startswith("background") or p=="bg": return "bg"
    if p.startswith("border") or p.startswith("outline") or p in("boxshadow","bd","rule"): return "border"
    if p in("fill","stroke"): return "svg"
    return "other"
t=collections.defaultdict(collections.Counter)
for f in fs:
    s=open(os.path.join(root,f),encoding="utf-8").read()
    for m in tok.finditer(s):
        props=assign.findall(s[max(0,m.start()-300):m.start()])
        t[m.group(1)][role(props[-1] if props else "")]+=1
both=[(n,c) for n,c in t.items() if c["fg"] and c["bg"]]
print("tokens used as BOTH text colour and background:",len(both),"of",len(t))
for n,c in sorted(t.items(),key=lambda x:-sum(x[1].values())):
    print(f'{sum(c.values()):4}  fg={c["fg"]:3} bg={c["bg"]:3} border={c["border"]:3} svg={c["svg"]:2} other={c["other"]:2}  --{n}')
