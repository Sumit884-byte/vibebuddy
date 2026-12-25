
const SCENE = "s7e_interrupt";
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
await mark('say ' + "explain how the internet works, from typing a URL to seeing the page"); await say("explain how the internet works, from typing a URL to seeing the page");
{ const c0 = await page.locator('div.rounded-bl-sm.bg-muted').count(); const t0 = Date.now(); while (Date.now() - t0 < 40000 && (await page.locator('div.rounded-bl-sm.bg-muted').count()) <= c0) await sleep(300); await mark('reply appeared'); await sleep(8000); }
await mark('say ' + "wait, what is DNS, in one line?"); await say("wait, what is DNS, in one line?");
{ const t0 = Date.now(); while (Date.now() - t0 < 55000 && !(await page.getByText(/about what I was saying/i).count())) await sleep(400); await mark('picked up'); await sleep(45000); }
run = false; await cap; await fs.writeFile(dir + '/marks.txt', marks.join('\n')); await sleep(1500); console.log(SCENE, 'done');
