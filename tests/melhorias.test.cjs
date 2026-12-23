const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');

const root = join(__dirname, '..');
const main = readFileSync(join(root, 'main'), 'utf8');
const painel = readFileSync(join(root, 'painel'), 'utf8');
const script = painel.match(/<script>([\s\S]*?)<\/script>/)[1];
const plano = valor => JSON.parse(JSON.stringify(valor));

// Planilha simulada: o apóstrofo inicial força texto e não faz parte do valor, como no Sheets.
function backend(linhas = [], { arquivos = {}, falhaExcluir = false } = {}) {
  const rows = [['Nome', 'Assunto', 'Conteudo', 'Data Atualização'], ...linhas];
  const escritos = [];
  const lixeira = [];
  const enviados = [];
  const gravar = v => { escritos.push(v); return typeof v === 'string' && v.startsWith("'") ? v.slice(1) : v; };
  const sheet = {
    getDataRange: () => ({ getValues: () => rows, getRow: () => 1 }),
    getFilter: () => null,
    getRange: (r, c) => ({
      setValues(v) { rows[r - 1] = v[0].map(gravar); },
      setValue(v) { rows[r - 1][c - 1] = gravar(v); }
    }),
    appendRow: r => rows.push(r.map(gravar)),
    deleteRow(i) { if (falhaExcluir) throw new Error('Protegida'); rows.splice(i - 1, 1); }
  };
  const pastas = [];
  const context = vm.createContext({
    console: { error() {} }, MimeType: { HTML: 'text/html' },
    SpreadsheetApp: { getActiveSpreadsheet: () => ({ getSheetByName: () => sheet }) },
    Session: { getScriptTimeZone: () => 'UTC' },
    Utilities: { formatDate: (d, tz, f) => f === 'dd/MM/yyyy' ? '01/12/2026' : 'agora' },
    GmailApp: { sendEmail: (...a) => enviados.push(a) },
    DriveApp: {
      getFileById(id) {
        if (!(id in arquivos)) throw new Error('Não encontrado');
        return { setTrashed: () => lixeira.push(id), getBlob: () => ({ getDataAsString: () => arquivos[id] }) };
      },
      getFoldersByName: () => { let i = 0; return { hasNext: () => i < pastas.length, next: () => pastas[i++] }; },
      createFolder: () => ({ nova: true, createFile(nome, html) { arquivos.novo = html; return { getId: () => 'novo' }; } })
    }
  });
  vm.runInContext(main, context);
  return { context, rows, escritos, lixeira, enviados, pastas, arquivos };
}

test('nome de template convertido em número pela planilha ainda salva, exporta e exclui', () => {
  const { context, rows } = backend([[2026, 'A', '<p>x</p>', '']]);
  assert.equal(context.salvarNovoTemplate('2026', '2026', 'B', '<p>y</p>').success, true);
  assert.equal(rows.length, 2, 'Atualiza em vez de duplicar');
  assert.equal(context.exportarTemplatesLista(['2026']).data.length, 1);
  assert.equal(context.excluirTemplate('2026').success, true);
  assert.equal(rows.length, 1);
});

test('nome convertido em data é listado como texto e continua carregável', () => {
  const { context, rows } = backend();
  rows.push([vm.runInContext('new Date(0)', context), 'A', '<p>x</p>', '']);
  assert.deepEqual(plano(context.listarMeusTemplates()), ['01/12/2026']);
  assert.equal(context.carregarTemplateEspecifico('01/12/2026').success, true);
});

test('nome, assunto e corpo são gravados como texto, sem virar data ou fórmula', () => {
  const { context, escritos } = backend();
  context.salvarNovoTemplate(null, 'Dezembro 2026', '=1+1', '=corpo');
  assert.deepEqual(escritos.slice(0, 3), ["'Dezembro 2026", "'=1+1", "'=corpo"]);
  context.renomearTemplateBackend('Dezembro 2026', ' 10/11 ');
  assert.ok(escritos.includes("'10/11"));
});

test('nome vazio é recusado ao salvar e renomear', () => {
  const { context, rows } = backend([['A', 'A', '<p>x</p>', '']]);
  assert.equal(context.salvarNovoTemplate(null, '  ', 'B', '<p>y</p>').success, false);
  assert.equal(context.renomearTemplateBackend('A', '  ').success, false);
  assert.equal(rows[1][0], 'A');
});

test('falha ao excluir a linha não descarta o conteúdo no Drive', () => {
  const { context, lixeira } = backend([['A', 'A', 'DRIVE:x', '']], { arquivos: { x: 'corpo' }, falhaExcluir: true });
  assert.throws(() => context.excluirTemplate('A'));
  assert.deepEqual(lixeira, []);
});

test('corpo iniciado por DRIVE: não aponta para arquivos alheios', () => {
  const { context, rows, arquivos, lixeira } = backend([], { arquivos: { alheio: 'segredo' } });
  context.importarTemplatesGeral([{ nome: 'A', assunto: 'A', corpo: 'DRIVE:alheio' }]);
  assert.equal(rows[1][2], 'DRIVE:novo');
  assert.equal(arquivos.novo, 'DRIVE:alheio');
  context.excluirTemplate('A');
  assert.deepEqual(lixeira, ['novo']);
});

test('pasta de templates na lixeira é ignorada', () => {
  const { context, pastas } = backend();
  const ativa = { isTrashed: () => false };
  pastas.push({ isTrashed: () => true });
  assert.equal(context.getPastaTemplates().nova, true);
  pastas.push(ativa);
  assert.equal(context.getPastaTemplates(), ativa);
});

test('arquivo ausente no Drive gera erro, nunca vira corpo de e-mail', () => {
  const { context } = backend([['A', 'A', 'DRIVE:x', '']]);
  const r = context.carregarTemplateEspecifico('A');
  assert.equal(r.success, false);
  assert.match(r.message, /Drive/);
  const exp = context.exportarTemplatesLista(['A']);
  assert.deepEqual(plano(exp.falhas), ['A']);
});

test('variáveis funcionam com quebra de linha e & no cabeçalho', () => {
  const { context } = backend();
  const p = (t, h) => context.personalizarTexto(t, [h], ['ok']);
  assert.equal(p('{{Valor Total}}', 'Valor\nTotal'), 'ok');
  assert.equal(p('{{Nome &amp; Cia}}', 'Nome & Cia'), 'ok');
  assert.equal(p('{{Nome & Cia}}', 'Nome & Cia'), 'ok');
  assert.equal(p('{{ <b>Valor</b>&nbsp;Total }}', 'Valor  Total'), 'ok');
});

test('linhas vazias e cabeçalhos vazios são ignorados', () => {
  const { context, rows } = backend();
  rows.splice(0, 1, ['Email', '', 'Nome'], ['a@x.com', '', 'Ana'], ['', ' ', ''], ['', '', 0]);
  assert.equal(context.contarDestinatarios(), 2);
  assert.deepEqual(plano(context.getVariaveisDisponiveis()), ['Email', 'Nome']);
});

test('preview mostra os mesmos destinatários do envio', () => {
  const { context, rows } = backend();
  rows.splice(0, 1, ['Email'], ['inválido; a@x.com\nb@x.com, A@x.com'], ['inválido'], ['']);
  rows.push(['c@x.com']);
  const r = context.gerarPreview('x', 'y', 0);
  assert.equal(r.para, 'a@x.com');
  assert.equal(r.cc, 'b@x.com');
  assert.match(context.gerarPreview('x', 'y', 1).para, /Nenhum e-mail válido/);
});

test('CC não repete o destinatário principal, sem diferenciar maiúsculas', () => {
  const { context } = backend();
  assert.deepEqual(plano(context.destinatariosDaLinha_('a@x.com;B@x.com', ['A@x.com', 'b@x.com', 'c@x.com'])),
    { para: 'a@x.com', cc: ['B@x.com', 'c@x.com'], quantidade: 3 });
});

test('CC global inválido é informado em vez de ignorado', () => {
  const { context } = backend();
  context.comLockEnvio_ = f => f();
  context.lerEnvio_ = () => null;
  context.getSheetDataComFiltro = () => [['Email'], ['a@x.com']];
  const r = context.executarEnvioEmMassa('x', 'y', 'ok@x.com; gerencia@empresa', [], []);
  assert.equal(r.success, false);
  assert.match(r.message, /gerencia@empresa/);
});

test('versão em texto puro contém a mensagem, sem estilos, e preserva links', () => {
  const { context, enviados, rows } = backend();
  assert.equal(context.htmlParaTexto_('<style>p{}</style><p>Olá&nbsp;Ana &amp; Cia</p><a href="https://x.com">Boleto</a><img src="cid:1">'),
    'Olá Ana & Cia\nBoleto (https://x.com)');
  assert.equal(context.htmlParaTexto_('<img src="cid:1">'), 'Email em formato HTML.');
  rows.splice(0, 1, ['Nome'], ['Ana']);
  context.enviarEmailTeste('<p>Olá {{Nome}}</p>', 'A', ' eu@x.com ', [], []);
  assert.equal(enviados[0][0], 'eu@x.com');
  assert.match(enviados[0][2], /^Olá Ana/);
});

function frontend() {
  const context = vm.createContext({ window: {}, console, document: {} });
  vm.runInContext(script, context);
  return context;
}

test('links sem protocolo são completados e links ativos são recusados', () => {
  const { normalizarUrl } = frontend();
  assert.equal(normalizarUrl(' www.x.com/a '), 'https://www.x.com/a');
  assert.equal(normalizarUrl('x.com:8080'), 'https://x.com:8080');
  assert.equal(normalizarUrl('http://x.com'), 'http://x.com');
  assert.equal(normalizarUrl('ana@x.com'), 'mailto:ana@x.com');
  assert.equal(normalizarUrl('tel:119'), 'tel:119');
  assert.equal(normalizarUrl('{{Link}}'), '{{Link}}');
  for (const ruim of ['https://', '', 'javascript:alert(1)', ' JavaScript:x']) assert.equal(normalizarUrl(ruim), '');
});

test('largura de imagem aceita número puro e recusa valores inválidos', () => {
  const { normalizarLargura } = frontend();
  assert.equal(normalizarLargura('300'), '300px');
  assert.equal(normalizarLargura(' 50 % '), '50%');
  assert.equal(normalizarLargura('300PX'), '300px');
  assert.equal(normalizarLargura('auto'), 'auto');
  assert.equal(normalizarLargura('10em'), '10em');
  assert.equal(normalizarLargura('grande'), '');
  assert.equal(normalizarLargura('0'), '');
});

test('variáveis desconhecidas são detectadas com a mesma regra do servidor', () => {
  const context = frontend();
  assert.deepEqual(plano(context.variaveisDesconhecidas('{{Nome}} {{Nmoe}}')), []); // Lista ainda não carregada.
  vm.runInContext("state.variaveis = ['Nome', 'A & B'].map(normalizarChave)", context);
  assert.deepEqual(plano(context.variaveisDesconhecidas('{{ nome }} {{Nmoe}} {{A &amp; B}} {{<b>Nmoe</b>}}')), ['Nmoe']);
  const { context: servidor } = backend();
  for (const t of ['A &amp; B', ' <i>Valor</i>\n Total ', '&lt;b&gt;x', 'É&nbsp;a']) {
    assert.equal(context.normalizarChave(t), servidor.normalizarChave_(t));
  }
});

test('painel abre no último tamanho medido, sempre dentro de limites seguros', () => {
  const props = new Map();
  let aberto;
  const { context } = backend();
  context.PropertiesService = { getUserProperties: () => ({ getProperty: k => props.get(k) || null, setProperty: (k, v) => props.set(k, v) }) };
  context.Session.getActiveUser = () => ({ getEmail: () => 'a@x.com' });
  const saida = { setWidth(v) { this.l = v; return this; }, setHeight(v) { this.a = v; return this; } };
  context.HtmlService = { createTemplateFromFile: () => ({ evaluate: () => saida }) };
  context.SpreadsheetApp.getUi = () => ({ showModalDialog: (html, titulo) => { aberto = [html.l, html.a, titulo]; } });
  const abrir = () => { context.abrirPainel(); return aberto; };
  assert.deepEqual(abrir(), [1150, 850, 'Auto Email']);
  context.salvarTamanhoPainel(980.4, 540);
  assert.deepEqual(abrir(), [980, 540, 'Auto Email']);
  context.salvarTamanhoPainel(1, 99999);
  assert.deepEqual(abrir(), [320, 850, 'Auto Email']);
  props.set('TAMANHO_PAINEL', 'lixo');
  assert.deepEqual(abrir(), [1150, 850, 'Auto Email']);
});

test('nome do sistema não se repete no conteúdo visível do painel', () => {
  const corpo = painel.split('<body>')[1].split('<script>')[0];
  assert.doesNotMatch(corpo, /auto ?email/i);
});
