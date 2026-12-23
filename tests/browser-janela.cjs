// Opcional: mesmas dependências locais de tests/browser-preview.cjs.
// Executar: node tests/browser-janela.cjs
// Abre o painel em um iframe de outra origem, como o Google Sheets faz, e simula google.script.host.
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { chromium: playwright } = require('playwright-core');
const chromiumModule = require('@sparticuz/chromium');
const chromium = chromiumModule.default || chromiumModule;
const html = readFileSync(join(__dirname, '..', 'painel'), 'utf8');

async function comPagina(viewport, url, externo, acao) {
  const browser = await playwright.launch({ executablePath: await chromium.executablePath(), args: chromium.args, headless: true });
  try {
    const page = await browser.newPage({ viewport });
    const erros = [];
    page.on('pageerror', e => erros.push(e.message));
    await page.route('**/*', route => {
      const u = route.request().url();
      if (u === 'https://painel.test/') return route.fulfill({ contentType: 'text/html', body: html });
      if (u === 'https://planilha.test/') return route.fulfill({ contentType: 'text/html', body: `<body style="margin:0;overflow:hidden">
        <iframe src="https://painel.test/" style="position:absolute;border:0;width:1150px;height:850px;top:50px;left:0"></iframe>
        <script>onmessage = e => { document.querySelector('iframe').style[e.data[0]] = e.data[1] + 'px'; }</script>` });
      return route.abort();
    });
    await page.addInitScript(externo => {
      if (location.host !== 'painel.test') return;
      window.externo = externo;
      if (externo) {
        Object.defineProperty(window, 'outerWidth', { get: () => window.externo[0] });
        Object.defineProperty(window, 'outerHeight', { get: () => window.externo[1] });
      }
      window.alert = () => {};
      window.salvo = null;
      const respostas = { getVariaveisDisponiveis: ['Nome', 'Email', 'Valor Total'], listarMeusTemplates: ['T'], getEnvioPendente: null,
        gerarPreview: { index: 0, total: 2, para: 'ana@example.com', cc: '-', assuntoPreview: 'A', htmlPreview: '<p>Oi</p>' } };
      window.google = { script: { host: { setWidth: v => parent.postMessage(['width', v], '*'), setHeight: v => parent.postMessage(['height', v], '*') } } };
      Object.defineProperty(window.google.script, 'run', { get() {
        let success = () => {};
        const proxy = new Proxy({}, { get(_, name) {
          if (name === 'withSuccessHandler') return handler => { success = handler; return proxy; };
          if (name === 'withFailureHandler') return () => proxy;
          if (name === 'salvarTamanhoPainel') return (...args) => { window.salvo = args; };
          return () => queueMicrotask(() => success(respostas[name]));
        } });
        return proxy;
      } });
    }, externo);
    await page.goto(url);
    await acao(page);
    assert.deepEqual(erros, []);
  } finally {
    await browser.close();
  }
}

(async () => {
  // Todos os controles principais ficam dentro da janela, em qualquer tamanho suportado.
  for (const [width, height] of [[1150, 850], [1150, 480], [900, 600], [701, 500], [640, 560], [400, 640], [320, 480]]) {
    await comPagina({ width, height }, 'https://painel.test/', null, async page => {
      await page.locator('.chip').first().waitFor();
      for (const modo of ['edit', 'view']) {
        await page.evaluate(m => setMode(m), modo);
        await page.waitForTimeout(150);
        const fora = await page.evaluate(() => [...document.querySelectorAll('.top-bar button, .toolbar > *, #inpSubject, .preview-header > *, .sidebar .btn, .chip')]
          .filter(el => el.offsetParent).filter(el => { const r = el.getBoundingClientRect(); return r.left < 0 || r.right > innerWidth + 1; }).map(el => el.outerHTML.slice(0, 80)));
        assert.deepEqual(fora, [], `${width}x${height} ${modo}`);
        const corpo = await page.locator(modo === 'edit' ? '#editorDiv' : '.preview-body').boundingBox();
        assert.ok(corpo.y + 60 <= height, `${width}x${height} ${modo}: conteúdo visível sem rolar (y=${corpo.y})`);
      }
    });
    console.log(`ok   controles visíveis em ${width}x${height}`);
  }

  const tamanho = page => page.locator('iframe').evaluate(el => [el.offsetWidth, el.offsetHeight]);
  const painelDe = page => page.frames().find(f => f.url() === 'https://painel.test/');

  // Navegador grande: mantém o tamanho original.
  await comPagina({ width: 1600, height: 1100 }, 'https://planilha.test/', [1600, 1200], async page => {
    await page.waitForTimeout(1000);
    assert.deepEqual(await tamanho(page), [1150, 850]);
  });
  console.log('ok   tela grande mantém 1150x850');

  // Notebook: a estimativa reduz, guarda o tamanho e acompanha o navegador ao crescer.
  await comPagina({ width: 1366, height: 640 }, 'https://planilha.test/', [1366, 768], async page => {
    await page.waitForTimeout(2500);
    assert.deepEqual(await tamanho(page), [1150, 548]);
    assert.deepEqual(await painelDe(page).evaluate(() => window.salvo), [1150, 548]);
    await page.setViewportSize({ width: 1366, height: 1000 });
    await painelDe(page).evaluate(() => { window.externo = [1366, 1100]; });
    await page.waitForTimeout(1500);
    assert.deepEqual(await tamanho(page), [1150, 850]);
  });
  console.log('ok   notebook reduz, guarda e volta a crescer');

  // Zoom ou barras extras: a estimativa erra, e a medição da área visível corrige sem oscilar.
  await comPagina({ width: 900, height: 500 }, 'https://planilha.test/', [1600, 1200], async page => {
    await page.waitForTimeout(1500);
    const primeiro = await tamanho(page);
    assert.ok(primeiro[0] <= 900 && primeiro[1] + 50 <= 500, String(primeiro));
    await page.waitForTimeout(1500);
    assert.deepEqual(await tamanho(page), primeiro);
  });
  console.log('ok   corte por zoom é medido e corrigido, sem oscilar');
})().catch(error => { console.error(error); process.exitCode = 1; });
