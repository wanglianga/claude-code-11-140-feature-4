// E2E for the fictional-rule support builder.
// Run while `npm run preview` serves http://127.0.0.1:8080.
import { existsSync } from 'node:fs';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const shotDir = join(root, 'verification');
mkdirSync(shotDir, { recursive: true });

let chromium;
try {
  ({ chromium } = await import('playwright'));
} catch {
  ({ chromium } = await import('/tmp/pwtest/node_modules/playwright/index.mjs'));
}

const BASE = process.env.SMOKE_BASE || 'http://127.0.0.1:8080';
const results = [];
const errors = [];
function check(name, cond, extra = '') {
  results.push({ name, ok: !!cond, extra });
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? ` — ${extra}` : ''}`);
  if (!cond) process.exitCode = 1;
}

const SHELL = '/home/node/.cache/ms-playwright/chromium_headless_shell-1255/chrome-linux/headless_shell';
const browser = await chromium.launch({
  headless: true,
  executablePath: existsSync(SHELL) ? SHELL : undefined,
  args: ['--no-sandbox', '--enable-unsafe-swiftshader', '--use-angle=swiftshader', '--disable-dev-shm-usage', '--disable-background-networking'],
});
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
page.on('console', (m) => {
  if (m.type() === 'error' && !/favicon|404/.test(m.text())) errors.push(`console: ${m.text()}`);
});

async function openSample(labelPart) {
  await page.locator('.top-actions .menu').nth(1).locator('.top-btn').click();
  await page.waitForTimeout(120);
  await page.locator('.menu-item', { hasText: labelPart }).click();
  await page.waitForTimeout(400);
}
async function metric(label) {
  return page.locator('.sp-metric', { hasText: label }).locator('.sp-metric-value').textContent();
}

try {
  await page.goto(BASE, { waitUntil: 'networkidle', timeout: 30000 });
  await page.waitForSelector('.viewport-canvas', { timeout: 10000 });
  await page.waitForTimeout(800);

  // ---- 双悬格教学场景 ----
  await openSample('双悬格');
  await page.waitForTimeout(500);
  // 自动切到支撑 tab。
  check('support tab active', (await page.locator('.rtab.active').textContent())?.includes('支撑构建'));
  const notice = await page.locator('.support-notice').textContent();
  check('fictional-rule notice shown (not a print certification)', /虚构|非真实/.test(notice ?? ''), notice ?? '');

  // shared 策略，预算 6 → 3 格共用。
  await page.locator('.sp-field select').selectOption('shared');
  await page.locator('.support-actions .mini-btn.primary').click();
  await page.waitForTimeout(300);
  let status = await page.locator('.support-status').textContent();
  check('shared plan valid', /合格/.test(status ?? ''), status ?? '');
  const usedShared = (await metric('预算 / 已用')) ?? '';
  check('shared uses 3 support cells within budget 6', /\/\s*3\b/.test(usedShared), usedShared);
  const hanging = await metric('悬空模型格');
  check('two hanging cells reported', /2/.test(hanging ?? ''), hanging ?? '');
  const contacts = await metric('接触模型支撑');
  check('one contact support cell', /1/.test(contacts ?? ''), contacts ?? '');
  const trapped = await metric('不可拆位置');
  check('zero trapped in open scene', (trapped ?? '').trim().startsWith('0'), trapped ?? '');
  await page.screenshot({ path: join(shotDir, 'support-01-shared-3cells.png') });

  // 切到 direct → 6 格直柱。
  await page.locator('.sp-field select').selectOption('direct');
  await page.locator('.support-actions .mini-btn.primary').click();
  await page.waitForTimeout(300);
  status = await page.locator('.support-status').textContent();
  check('direct plan valid', /合格/.test(status ?? ''), status ?? '');
  const usedDirect = (await metric('预算 / 已用')) ?? '';
  check('direct uses 6 support cells', /\/\s*6\b/.test(usedDirect), usedDirect);

  // 预算收紧到 2 → 必须失败，不部分合格，且有覆盖证据。
  const budgetInput = page.locator('.sp-field input').nth(1);
  await budgetInput.fill('2');
  await page.locator('.support-actions .mini-btn.primary').click();
  await page.waitForTimeout(300);
  status = await page.locator('.support-status').textContent();
  check('tight budget fails (no partial pass)', /未找到|失败/.test(status ?? ''), status ?? '');
  const coverage = await page.locator('.sp-coverage').textContent();
  check('coverage evidence retained', /需求闭合\s*0?\d?\s*\/\s*2|候选评估/.test(coverage ?? ''), (coverage ?? '').replace(/\s+/g, ' ').slice(0, 120));
  check('reason does not claim impossibility', /不证明不存在/.test(status ?? '') || /不证明不存在/.test((await page.locator('.sp-reason').textContent()) ?? ''));
  await page.screenshot({ path: join(shotDir, 'support-02-budget-failed.png') });

  // 恢复预算 6，重新生成 shared 并确认。
  await budgetInput.fill('6');
  await page.locator('.sp-field select').selectOption('shared');
  await page.locator('.support-actions .mini-btn.primary').click();
  await page.waitForTimeout(300);
  await page.getByRole('button', { name: '确认', exact: true }).click();
  await page.waitForTimeout(200);
  status = await page.locator('.support-status').textContent();
  check('plan confirmed', /已确认/.test(status ?? ''), status ?? '');

  // 承托路径：开检查模式，在预览 canvas 点悬空格 (0,0,3)。S=32,O=16 → u=16,v=15。
  const slider = page.locator('.support-panel input[type=range]');
  await slider.fill('3');
  await page.waitForTimeout(200);
  const cv = page.locator('.support-panel .section-canvas');
  const box = await cv.boundingBox();
  const u = 16 / 32, v = 15 / 32;
  await cv.click({ position: { x: box.width * u + 2, y: box.height * v + 2 } });
  await page.waitForTimeout(300);
  const pathText = await page.locator('.sp-path').textContent().catch(() => '');
  check('bearing path shown down to platform z=0', /落到平台|0,0,0|1,0,0/.test(pathText ?? ''), (pathText ?? '').replace(/\s+/g, ' ').slice(0, 120));
  await page.screenshot({ path: join(shotDir, 'support-03-bearing-path.png') });

  // 隐藏模型只看支撑。
  await page.locator('.support-toggles .check-row').first().locator('input').check();
  await page.waitForTimeout(300);
  check('hide-model checkbox checked', await page.locator('.support-toggles .check-row').first().locator('input').isChecked());
  await page.screenshot({ path: join(shotDir, 'support-04-model-hidden.png') });
  await page.locator('.support-toggles .check-row').first().locator('input').uncheck();

  // 导出逐层清单（捕获下载）。
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 8000 }),
    page.locator('.support-actions .mini-btn', { hasText: '导出逐层清单' }).click(),
  ]);
  const fname = download.suggestedFilename();
  check('manifest downloaded with separate model/support layers', /support-layers/.test(fname), fname);
  const content = JSON.parse(await streamToString(download));
  check('manifest carries fictional rule tag', content.ruleTag === 'fictional-build-rules-v1');
  check('manifest model count 2 / support 3', content.modelCellCount === 2 && content.supportCellCount === 3, `m=${content.modelCellCount} s=${content.supportCellCount}`);
  let separate = true;
  for (const l of content.layers) {
    const sup = new Set(l.support.map((c) => c.join(',')));
    if (l.model.some((m) => sup.has(m.join(',')))) separate = false;
  }
  check('no cell appears as both model and support', separate);

  // ---- 保存重开：IndexedDB 持久化支撑方案 ----
  await page.waitForTimeout(900);
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForSelector('.viewport-canvas');
  await page.waitForTimeout(1000);
  await page.locator('.right-tabs .rtab', { hasText: '支撑构建' }).click();
  await page.waitForTimeout(400);
  status = await page.locator('.support-status').textContent();
  check('support plan restored after reload', /已确认/.test(status ?? ''), status ?? '');
  const restoredUsed = (await metric('预算 / 已用')) ?? '';
  check('restored support count 3', /\/\s*3\b/.test(restoredUsed), restoredUsed);

  // ---- 封闭空腔：不可拆阻断 ----
  await openSample('封闭空腔');
  await page.waitForTimeout(500);
  await page.locator('.support-actions .mini-btn.primary').click();
  await page.waitForTimeout(300);
  status = await page.locator('.support-status').textContent();
  check('sealed cavity plan rejected as non-removable', /未找到|失败/.test(status ?? ''), status ?? '');
  const trapped2 = await metric('不可拆位置');
  check('trapped supports located', parseInt((trapped2 ?? '0').replace(/[^\d]/g, ''), 10) > 0, trapped2 ?? '');
  const reason = await page.locator('.sp-reason').textContent();
  check('non-removable reason text', /不可拆|封在/.test(reason ?? ''), reason ?? '');
  const violations = await page.locator('.sp-violation').count();
  check('specific violating cells listed', violations > 0, `${violations} items`);
  await page.screenshot({ path: join(shotDir, 'support-05-sealed-cavity-trapped.png') });
} catch (e) {
  errors.push(`smoke exception: ${e && e.stack ? e.stack : String(e)}`);
  process.exitCode = 1;
} finally {
  await page.screenshot({ path: join(shotDir, 'support-06-final.png') }).catch(() => undefined);
  await browser.close();
}

async function streamToString(d) {
  const stream = await d.createReadStream();
  return new Promise((resolve, reject) => {
    const chunks = [];
    stream.on('data', (c) => chunks.push(c));
    stream.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    stream.on('error', reject);
  });
}

console.log('\n---- page errors ----');
for (const e of errors.slice(0, 20)) console.log(e);
const failed = results.filter((r) => !r.ok);
console.log(`\nSUPPORT SMOKE ${failed.length === 0 && errors.length === 0 ? 'OK' : 'FAILED'}: ${results.length - failed.length}/${results.length} checks, ${errors.length} page errors`);
if (failed.length || errors.length) process.exit(1);
