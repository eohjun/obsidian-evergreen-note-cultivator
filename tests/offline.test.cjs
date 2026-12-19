const { test } = require('node:test');
const assert = require('node:assert/strict');
const { buildSync } = require('esbuild');

function load(entry, obsidian = {}) {
  const { outputFiles } = buildSync({
    entryPoints: [entry], bundle: true, write: false,
    format: 'cjs', external: ['obsidian'],
  });
  const mod = {};
  new Function('module', 'require', outputFiles[0].text)(mod, id => {
    assert.equal(id, 'obsidian');
    return obsidian;
  });
  return mod.exports;
}

test('summaries count each source once and refresh the graph on each search', async () => {
  const { ObsidianNoteRepository } = load('src/core/adapters/obsidian/note-repository.ts');
  const files = Array.from({ length: 500 }, (_, i) => ({ path: i + '.md' }));
  const links = Object.fromEntries(files.map(f => [f.path, { '0.md': 3 }]));
  let scans = 0;
  const repo = new ObsidianNoteRepository({
    vault: { getMarkdownFiles: () => files },
    metadataCache: { getFileCache: () => null, get resolvedLinks() { scans++; return links; } },
  });
  const all = await repo.getAllNotes();
  assert.equal(all[0].backlinkCount, 500);
  assert.equal(all[1].backlinkCount, 0);
  assert.equal(scans, 1);
  links['0.md']['2.md'] = 1;
  const hits = await repo.searchNotes({ hasBacklinks: true, limit: 2 });
  assert.deepEqual(hits.map(f => f.path), ['0.md', '2.md']);
  assert.equal(scans, 2);
  assert.equal((await repo.searchNotes({ hasBacklinks: false, limit: 1 }))[0].path, '1.md');
});

test('saved model and cleared keys reach the registered provider', async () => {
  const requests = [];
  const { default: Plugin } = load('src/main.ts', {
    Plugin: class {}, ItemView: class {}, Modal: class {}, PluginSettingTab: class {},
    requestUrl: async req => {
      requests.push(req);
      return { json: { choices: [{ message: { content: 'ok' } }] } };
    },
  });
  const plugin = new Plugin();
  plugin.loadData = async () => ({
    ai: { provider: 'openai', apiKeys: { openai: 'fixture' }, models: { openai: 'gpt-5.5' } },
  });
  await plugin.loadSettings();
  plugin.initializeAIService();
  const provider = plugin.getCurrentProvider();
  assert.equal((await provider.simpleGenerate('hello')).content, 'ok');
  assert.equal(JSON.parse(requests[0].body).model, 'gpt-5.5');
  plugin.settings.ai.apiKeys.openai = '';
  plugin.settings.ai.models.openai = 'retired';
  plugin.updateAIService();
  assert.equal(provider.modelId, load('src/core/domain/constants/model-configs.ts').AI_PROVIDERS.openai.defaultModel);
  assert.equal(plugin.settings.ai.models.openai, 'retired');
  assert.equal((await provider.simpleGenerate('hello')).success, false);
  assert.equal(requests.length, 1);
});
