"""var(--x) references whose --x is never defined in src, so the fallback (or nothing) always applies.
python3 -I docs/research/dark-mode-spike/inventory-undefined.py <repo-root>"""
import re,subprocess,sys,os,collections
root=sys.argv[1]
fs=[f for f in subprocess.run(["git","-C",root,"ls-files","src"],stdout=subprocess.PIPE,universal_newlines=True).stdout.split()
    if re.search(r"\.(tsx?|jsx?|css)$",f) and "prototypes/" not in f and "src/uswds/uswds.css"!=f]
defined=set(); refs=collections.defaultdict(list)
for f in fs:
    s=open(os.path.join(root,f),encoding="utf-8").read()
    defined|=set(re.findall(r"(--[a-zA-Z0-9-]+)\s*:",s)); defined|=set(re.findall(r"""["'](--[a-zA-Z0-9-]+)["']\s*:""",s))
    defined|=set(re.findall(r"`(--color-)\$\{",s))
    if ".test." in f or "__tests__" in f: continue
    for i,l in enumerate(s.splitlines(),1):
        for n,fb in re.findall(r"var\((--[a-zA-Z0-9-]+)\s*(,[^)]*)?\)",l): refs[n].append((f,i,fb.strip(", ")))
und={n:v for n,v in refs.items() if n not in defined}
for n,v in sorted(und.items(),key=lambda x:-len(x[1])):
    print(len(v),n,"fallbacks:",sorted(set(x[2] for x in v))[:4],"e.g.",f"{v[0][0]}:{v[0][1]}")

# ---- Headline: undefined tokens the app itself is responsible for ----------
# Exempt, with the reason:
#   --radix-*  set at runtime on the element by Radix UI's own JS, so no sheet
#              defines them; the empty fallback is shadcn's.
#   the vendored USWDS sheets under src/design-system/  generated upstream; not
#              hand-edited (same exemption as the palette inventory).
def exempt(name,uses):
    if name.startswith("--radix-"): return True
    return all(f.startswith("src/design-system/") for f,_,_ in uses)
app=[(n,v) for n,v in und.items() if not exempt(n,v)]
print("\n== headline")
print(f"app-relevant undefined tokens: {len(app)}")
for n,v in sorted(app): print(f"   {n} e.g. {v[0][0]}:{v[0][1]}")
