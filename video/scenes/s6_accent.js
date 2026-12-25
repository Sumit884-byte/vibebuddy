
const SCENE = "s6_accent";
let tab = (await listBrowserTabs()).find(t => (t.url || '').startsWith('http://localhost:8799'));
if (tab) await attachBrowserTab(tab.targetId); else await openTab('http://localhost:8799', { waitUntil: 'domcontentloaded' });
await page.emulate({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1.5 });
await sleep(800);
const dir = './artifacts/frames/' + SCENE;
await fs.mkdir(dir, { recursive: true });
let run = true;
const cap = (async () => { while (run) { const b = await page.screenshot({ type: 'jpeg', quality: 82 }); await fs.writeFile(dir + '/' + Date.now() + '.jpg', b); } })();
const box = () => page.getByPlaceholder('Or type a message…');
const say = async (t) => { await box().click(); await box().pressSequentially(t, { delay: 38 }); await sleep(250); await box().press('Enter'); };
const marks = []; const mark = async (label) => { marks.push(Date.now() + ' ' + label); };
await sleep(1000);
await page.getByRole("button", { name: /Settings/ }).click(); await sleep(1200);
await mark("settings open");
await page.getByRole("tab", { name: /Sound/ }).click(); await sleep(1200);
await mark("sound tab");
await page.getByRole("combobox").filter({ hasText: /Alpha|Indian|female|male/ }).first().click(); await sleep(1500);
await mark("picker open");
for (let i = 0; i < 6; i++) { await page.mouse.wheel(0, 260); await sleep(700); }
await sleep(2000);
await page.keyboard.press("Escape"); await sleep(600); await page.keyboard.press("Escape"); await sleep(800);
run = false; await cap; await fs.writeFile(dir + '/marks.txt', marks.join('\n')); await sleep(1500); console.log(SCENE, 'done');
