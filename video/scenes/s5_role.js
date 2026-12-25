
const SCENE = "s5_role";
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
{ const nb = page.getByRole('button', { name: 'New chat' }); if (await nb.isEnabled()) { await nb.click(); await sleep(900); } }
await sleep(1500);
await mark('say ' + "act like a Japanese girl with some randomness"); await say("act like a Japanese girl with some randomness");
await sleep(20000);
await mark('say ' + "what did you do today?"); await say("what did you do today?");
await sleep(26000);
await mark('say ' + "okay, be yourself again"); await say("okay, be yourself again");
await sleep(8000);
run = false; await cap; await fs.writeFile(dir + '/marks.txt', marks.join('\n')); await sleep(1500); console.log(SCENE, 'done');
