"""Write an Aside REPL script that records one scene: actions typed into VibeBuddy, frames saved."""
import json, sys
name, steps = sys.argv[1], json.loads(sys.argv[2])
js = f"""
const SCENE = {json.dumps(name)};
let tab = (await listBrowserTabs()).find(t => (t.url || '').startsWith('http://localhost:8799'));
if (tab) {{ await attachBrowserTab(tab.targetId); await page.reload({{ waitUntil: 'domcontentloaded' }}); }} else await openTab('http://localhost:8799', {{ waitUntil: 'domcontentloaded' }});
await page.emulate({{ viewport: {{ width: 1600, height: 1000 }}, deviceScaleFactor: 1.5 }});
await sleep(800);
const dir = './artifacts/frames/' + SCENE;
await fs.mkdir(dir, {{ recursive: true }});
let run = true;
const cap = (async () => {{ while (run) {{ const b = await page.screenshot({{ type: 'jpeg', quality: 82 }}); await fs.writeFile(dir + '/' + Date.now() + '.jpg', b); }} }})();
const box = () => page.getByPlaceholder('Or type a message…');
const say = async (t) => {{ await box().click(); await box().pressSequentially(t, {{ delay: 38 }}); await sleep(250); await box().press('Enter'); }};
const marks = []; const mark = async (label) => {{ marks.push(Date.now() + ' ' + label); }};
"""
for kind, arg in steps:
    if kind == "say":
        js += f"await mark('say ' + {json.dumps(arg)}); await say({json.dumps(arg)});\n"
    elif kind == "wait":
        js += f"await sleep({int(arg * 1000)});\n"
    elif kind == "new":
        js += "{ const nb = page.getByRole('button', { name: 'New chat' }); if (await nb.isEnabled()) { await nb.click(); await sleep(900); } }\n"
    elif kind == "js":
        js += arg + "\n"
    elif kind == "mark":
        js += f"await mark({json.dumps(arg)});\n"
js += "run = false; await cap; await fs.writeFile(dir + '/marks.txt', marks.join('\\n')); await sleep(1500); console.log(SCENE, 'done');\n"
import os
open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "scenes", f"{name}.js"), "w").write(js)
