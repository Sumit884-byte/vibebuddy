
const SCENE = "s9f_fd";
let tab = (await listBrowserTabs()).find(t => (t.url || '').startsWith('http://localhost:8799'));
if (tab) { await attachBrowserTab(tab.targetId); await page.reload({ waitUntil: 'domcontentloaded' }); } else await openTab('http://localhost:8799', { waitUntil: 'domcontentloaded' });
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
await mark('say ' + "and if I put 50,000 in a fixed deposit at 7.2 percent compounded quarterly, how much will I have after 3 years?"); await say("and if I put 50,000 in a fixed deposit at 7.2 percent compounded quarterly, how much will I have after 3 years?");
await sleep(80000);
run = false; await cap; await fs.writeFile(dir + '/marks.txt', marks.join('\n')); await sleep(1500); console.log(SCENE, 'done');
