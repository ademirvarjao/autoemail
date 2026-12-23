// Opcional: mesmas dependências locais de tests/browser-preview.cjs.
// Executar: node tests/browser-editor.cjs [caminho-do-painel]
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { chromium: playwright } = require('playwright-core');
const chromiumModule = require('@sparticuz/chromium');
const chromium = chromiumModule.default || chromiumModule;
const html = readFileSync(process.argv[2] || join(__dirname, '..', 'painel'), 'utf8');

const casos = {
  async 'variável entra na posição do cursor'(page) {
    await page.locator('#editorDiv').click();
    await page.keyboard.type('Olá , tudo bem?');
    for (let i = 0; i < ', tudo bem?'.length; i++) await page.keyboard.press('ArrowLeft');
    await page.locator('.chip').first().click();
    assert.equal(await page.locator('#editorDiv').innerText(), 'Olá {{Nome}}, tudo bem?');
  },
  async 'negrito mantém a seleção'(page) {
    await page.locator('#editorDiv').click();
    await page.keyboard.type('forte');
    await page.keyboard.press('Control+A');
    await page.locator('[title="Negrito"]').click();
    assert.match(await page.locator('#editorDiv').innerHTML(), /<b>forte<\/b>|font-weight/);
  },
  async 'link sem seleção é inserido e completado'(page) {
    await page.locator('#editorDiv').click();
    await page.evaluate(() => { window.resposta = 'www.x.com'; inserirLink(); });
    assert.equal(await page.locator('#editorDiv a').getAttribute('href'), 'https://www.x.com');
  },
  async 'link com seleção preserva o texto'(page) {
    await page.locator('#editorDiv').click();
    await page.keyboard.type('boleto');
    await page.keyboard.press('Control+A');
    await page.evaluate(() => { window.resposta = '{{Link}}'; });
    await page.locator('[title="Inserir Link"]').click();
    assert.equal(await page.locator('#editorDiv a').innerText(), 'boleto');
    assert.equal(await page.locator('#editorDiv a').getAttribute('href'), '{{Link}}');
  },
  async 'template não executa eventos no painel e mantém estilos'(page) {
    await page.evaluate(() => {
      window.respostas.carregarTemplateEspecifico = { success: true, assunto: 'A',
        corpo: '<style>.a{color:red}</style><p class="a" style="margin:1px">Oi {{Nome}}</p><img src="x" onerror="window.__owned = true"><a href="java&#10;script:alert(1)">x</a>' };
      carregarTemplate('T');
    });
    await page.waitForTimeout(200);
    assert.equal(await page.evaluate(() => window.__owned), undefined);
    const corpo = await page.locator('#editorDiv').innerHTML();
    assert.match(corpo, /^<style>\.a\{color:red\}<\/style><p class="a" style="margin:1px">Oi \{\{Nome\}\}<\/p>/);
    assert.doesNotMatch(corpo, /onerror|script:/);
  },
  async 'carregar template pede confirmação antes de descartar texto não salvo'(page) {
    await page.locator('#editorDiv').click();
    await page.keyboard.type('rascunho');
    await page.evaluate(() => {
      window.respostas.carregarTemplateEspecifico = { success: true, assunto: 'A', corpo: 'novo' };
      carregarTemplate('T');
    });
    await page.waitForTimeout(100);
    assert.equal(await page.locator('#editorDiv').innerText(), 'rascunho');
    // Após confirmar e carregar, recarregar sem alterações não pergunta de novo.
    await page.evaluate(() => { window.aceitar = true; carregarTemplate('T'); });
    await page.waitForTimeout(100);
    await page.evaluate(() => { window.confirmacoes = []; carregarTemplate('T'); });
    assert.equal(await page.evaluate(() => window.confirmacoes.length), 0);
  },
  async 'novo template com nome existente pede confirmação'(page) {
    await page.locator('#inpSubject').fill('A');
    await page.locator('#editorDiv').click();
    await page.keyboard.type('corpo');
    await page.evaluate(() => { window.resposta = ' T '; salvarTemplateAtual(false); });
    assert.equal(await page.evaluate(() => window.chamadas.includes('salvarNovoTemplate')), false);
    assert.match(await page.evaluate(() => window.confirmacoes[0]), /Já existe/);
  },
  async 'disparo avisa variável sem coluna, mostra CC e o progresso'(page) {
    await page.locator('#inpSubject').fill('Oi {{Nome}}');
    await page.locator('#inpGlobalCC').fill('cc@x.com');
    await page.locator('#editorDiv').click();
    await page.keyboard.type('{{Nmoe}}');
    await page.evaluate(() => {
      window.aceitar = true;
      window.respostas.contarDestinatarios = 45;
      window.respostas.executarEnvioEmMassa = { success: true, pending: true, jobId: 'j', processados: 20, total: 45 };
      window.respostas.continuarEnvioEmMassa = undefined; // Mantém a chamada em andamento.
      enviarEmMassa();
    });
    await page.getByText('Enviando: 20 / 45').waitFor({ timeout: 2000 });
    const msg = await page.evaluate(() => window.confirmacoes[0]);
    assert.match(msg, /\{\{Nmoe\}\}/);
    assert.doesNotMatch(msg, /branco\): \{\{Nome/);
    assert.match(msg, /cc@x\.com/);
  },
  async 'imagem: height auto não vira atributo e largura só com número funciona'(page) {
    await page.evaluate(() => {
      document.getElementById('editorDiv').innerHTML = '<img src="data:image/gif;base64,R0lGODlhAQABAPAAAAAAAAAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==" style="width:40px">';
      window.resposta = '300';
    });
    await page.locator('#editorDiv img').click();
    const r = await page.evaluate(() => processarHtmlComImagens(document.getElementById('editorDiv').innerHTML));
    assert.match(r.html, /width="300"/);
    assert.doesNotMatch(r.html, /height="auto"/);
    assert.equal(r.imagens.length, 1);
    assert.equal(r.imagens[0].type, 'image/gif');
  }
};

(async () => {
  for (const [nome, caso] of Object.entries(casos)) {
    // Este Chromium roda em processo único e encerra junto com a página: use um por caso.
    const browser = await playwright.launch({ executablePath: await chromium.executablePath(), args: chromium.args, headless: true });
    try {
      const page = await browser.newPage({ viewport: { width: 1150, height: 850 } });
      page.setDefaultTimeout(5000);
      const erros = [];
      page.on('pageerror', e => erros.push(e.message));
      await page.route('**/*', route => route.request().url() === 'https://autoemail.test/'
        ? route.fulfill({ contentType: 'text/html', body: html }) : route.abort());
      await page.addInitScript(() => {
        Object.assign(window, { chamadas: [], confirmacoes: [], aceitar: false, resposta: null,
          respostas: { getVariaveisDisponiveis: ['Nome', 'Email'], listarMeusTemplates: ['T'], getEnvioPendente: null } });
        window.alert = () => {};
        window.confirm = msg => { window.confirmacoes.push(msg); return window.aceitar; };
        window.prompt = () => window.resposta;
        window.google = { script: {} };
        Object.defineProperty(window.google.script, 'run', { get() {
          let success;
          const proxy = new Proxy({}, { get(_, name) {
            if (name === 'withSuccessHandler') return handler => { success = handler; return proxy; };
            if (name === 'withFailureHandler') return () => proxy;
            return () => { window.chamadas.push(name); if (window.respostas[name] !== undefined) queueMicrotask(() => success(window.respostas[name])); };
          } });
          return proxy;
        } });
      });
      await page.goto('https://autoemail.test/');
      await page.locator('.chip').first().waitFor();
      try {
        await caso(page);
        assert.deepEqual(erros, []);
        console.log('ok   ' + nome);
      } catch (e) {
        process.exitCode = 1;
        console.log('FALHA ' + nome + ': ' + String(e.message).split('\n').slice(0, 6).join(' '));
      }
    } finally {
      await browser.close();
    }
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
