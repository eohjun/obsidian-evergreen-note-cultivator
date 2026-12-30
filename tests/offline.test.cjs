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
  let saved;
  plugin.saveData = async data => { saved = structuredClone(data); };
  await plugin.loadSettings();
  assert.equal(saved.ai.models.openai, 'gpt-6.3-astra');
  plugin.initializeAIService();
  const provider = plugin.getCurrentProvider();
  assert.equal((await provider.simpleGenerate('hello')).content, 'ok');
  assert.equal(JSON.parse(requests[0].body).model, 'gpt-6.3-astra');
  plugin.settings.ai.apiKeys.openai = '';
  plugin.settings.ai.models.openai = 'retired';
  plugin.updateAIService();
  assert.equal(provider.modelId, 'retired');
  assert.equal(plugin.settings.ai.models.openai, 'retired');
  assert.equal((await provider.simpleGenerate('hello')).success, false);
  assert.equal(requests.length, 1);
});

test('Grok reasoning preference survives restart and incomplete output is never accepted', async () => {
  const calls = [];
  const { default: Plugin } = load('src/main.ts', {
    Plugin: class {}, ItemView: class {}, Modal: class {}, PluginSettingTab: class {},
    requestUrl: async req => {
      calls.push(req);
      return { json: {
        choices: [{ finish_reason: 'length', message: { content: 'partial' } }],
        usage: { prompt_tokens: 200000, completion_tokens: 3, completion_tokens_details: { reasoning_tokens: 7 } },
      } };
    },
  });
  let writes = 0;
  let saved = {
    ai: { provider: 'grok', apiKeys: { grok: 'fixture' },
      models: { grok: 'grok-4-1-fast-non-reasoning', gemini: 'custom/id' } },
    assessmentHistory: { note: [] },
  };
  for (let restart = 0; restart < 2; restart++) {
    const plugin = new Plugin();
    plugin.loadData = async () => structuredClone(saved);
    plugin.saveData = async data => { saved = structuredClone(data); writes++; };
    await plugin.loadSettings();
    plugin.initializeAIService();
    const result = await plugin.getCurrentProvider().simpleGenerate('hello');
    assert.equal(result.success, false);
    assert.equal(result.content, '');
    assert.equal(result.usage.outputTokens, 10);
    assert.equal(result.usage.cost, 0.50005);
    assert.equal(JSON.parse(calls.at(-1).body).reasoning_effort, 'none');
  }
  assert.equal(writes, 1);
  assert.deepEqual(saved.ai.models, { grok: 'grok-4.3', gemini: 'custom/id' });
  assert.deepEqual(saved.assessmentHistory, { note: [] });
});

const stubs = {
  ItemView: class {}, Modal: class {}, Notice: class {}, Plugin: class {}, PluginSettingTab: class {},
};

test('connection inserts into the latest section or creates it, and rechecks duplicates', async () => {
  const { AssessmentModal } = load('src/views/assessment-modal.ts', stubs);
  const file = { path: 'A.md' };
  let text = 'New edit';
  const modal = new AssessmentModal({}, {}, file);
  modal.app = { vault: {
    getAbstractFileByPath: () => file,
    process: async (target, edit) => { assert.equal(target, file); text = edit(text); },
  } };
  const add = () => modal.insertConnectionLink('B', 'type', 'why');
  const line = '- [[B]] • type — why\n';
  assert.deepEqual(await add(), { success: true, alreadyLinked: false });
  assert.equal(text, 'New edit\n\n### 🔗 연결된 노트\n' + line);
  assert.equal((await add()).alreadyLinked, true);
  assert.equal(text.split(line).length, 2);
  for (const section of ['### Connected Notes', '### 연결된 생각', '### 🔗 연결된 노트']) {
    text = section + '\n- previous\n## Next\nkeep';
    await add();
    assert.equal(text, section + '\n- previous\n' + line + '## Next\nkeep');
    text = section;
    await add();
    assert.equal(text, section + '\n' + line);
  }
});

test('save uses the assessed file, preserves surrounding edits and literal feedback, and reloads scores', async () => {
  const { CultivatorView } = load('src/views/cultivator-view.ts', stubs);
  const view = new CultivatorView({}, {});
  const file = { path: 'A.md' };
  view.currentFile = file;
  let text = 'New edit\n> [!assessment]- Previous\n> old\n## Next\nkeep';
  const vault = {
    getAbstractFileByPath: () => file,
    process: async (target, edit) => { assert.equal(target, file); text = edit(text); },
  };
  view.app = { vault };
  view.lastAssessment = view.parseAssessmentCallout('> | 원자성 | 78pts | $& $1 |');
  await view.saveAssessmentToNote();
  assert.match(text, /^New edit\n> \[!assessment\]- 📊/);
  assert.ok(text.endsWith('> | 원자성 | 78pts | $& $1 |\n## Next\nkeep'));
  const saved = text;
  vault.getAbstractFileByPath = () => ({ path: file.path });
  view.generateAssessmentCallout = () => 'replaced';
  await view.saveAssessmentToNote();
  assert.equal(text, saved);
});
