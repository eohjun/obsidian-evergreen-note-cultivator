/**
 * Evergreen Note Cultivator - Obsidian Plugin
 *
 * A plugin that guides the note-writing process step by step and tracks note growth.
 * Evaluates note quality and manages maturity levels based on Zettelkasten principles.
 */

import { Plugin, Notice, TFile, type ObsidianProtocolData } from 'obsidian';
import type { ILLMProvider, LLMProviderType } from './core/domain';
import {
  AIService,
  initializeAIService,
  updateAIServiceSettings,
  getAIService,
  AssessmentHistoryService,
} from './core/application';
import type { AssessmentRecord } from './core/domain';
import {
  ClaudeProvider,
  OpenAIProvider,
  GeminiProvider,
  GrokProvider,
  ObsidianNoteRepository,
} from './core/adapters';
import { migrateSavedModels, resolveModel } from './core/domain/constants/model-configs';
import { CultivatorView, VIEW_TYPE_CULTIVATOR } from './views/cultivator-view';
import { AssessmentModal } from './views/assessment-modal';
import { CultivatorSettingTab } from './views/settings/settings-tab';
import { DEFAULT_SETTINGS, type PluginSettings } from './types';

const dashboardReasons = new Map([
  ['isolated', 'Isolated note'], ['noIn', 'No incoming links'],
  ['created', 'Check creation date'], ['status', 'Missing status'],
  ['tags', 'Missing tags'], ['hierarchy', 'Check tag hierarchy'],
  ['planned', 'Planned note'], ['ambiguous', 'Ambiguous link'],
  ['schema', 'Check properties'],
]);

export default class EvergreenNoteCultivatorPlugin extends Plugin {
  declare settings: PluginSettings;
  private aiService: AIService | null = null;
  private noteRepository!: ObsidianNoteRepository;
  private historyService!: AssessmentHistoryService;

  private readonly assessing = new Set<string>();
  private openingView?: Promise<CultivatorView | null>;
  private stopped = false;

  async onload(): Promise<void> {
    // Register before the first await, but wait for both the plugin and workspace.
    let ready!: () => void;
    const layout = new Promise<void>(resolve => { ready = resolve; });
    this.registerObsidianProtocolHandler('evergreen-assess', async params => {
      await layout;
      if (!this.stopped) await this.assessFromDashboard(params);
    });

    await this.loadSettings();

    // Initialize repository
    this.noteRepository = new ObsidianNoteRepository(this.app);

    // Initialize AI Service
    this.initializeAIService();

    // Initialize Assessment History Service
    this.historyService = new AssessmentHistoryService(
      this.settings.history.maxPerNote,
      async () => {
        const data = await this.loadData();
        return data?.assessmentHistory ?? null;
      },
      async (historyData: Record<string, AssessmentRecord[]>) => {
        const data = (await this.loadData()) ?? {};
        data.assessmentHistory = historyData;
        await this.saveData(data);
      },
    );
    await this.historyService.initialize();

    // Register view
    this.registerView(
      VIEW_TYPE_CULTIVATOR,
      (leaf) => new CultivatorView(leaf, this)
    );

    // Register commands
    this.addCommand({
      id: 'assess-current-note',
      name: 'Assess current note quality',
      callback: () => this.assessCurrentNote(),
    });

    this.addCommand({
      id: 'show-growth-guide',
      name: 'Show growth guide',
      callback: () => this.showGrowthGuide(),
    });

    this.addCommand({
      id: 'open-cultivator-sidebar',
      name: 'Open Cultivator sidebar',
      callback: () => this.activateView(),
    });

    this.addCommand({
      id: 'update-maturity',
      name: 'Update note maturity level',
      callback: () => this.updateMaturity(),
    });

    // Add ribbon icon
    this.addRibbonIcon('sprout', 'Evergreen Note Cultivator', () => {
      this.activateView();
    });

    // Add settings tab
    this.addSettingTab(new CultivatorSettingTab(this.app, this));

    this.app.workspace.onLayoutReady(() => {
      ready();
      if (!this.stopped && this.settings.display.autoOpenSidebar) void this.activateView();
    });

    console.log('Evergreen Note Cultivator: Plugin loaded');
  }

  async onunload(): Promise<void> {
    console.log('Evergreen Note Cultivator: Plugin unloaded');
    this.stopped = true;
    this.aiService = null;
  }

  async loadSettings(): Promise<void> {
    const loaded = await this.loadData();
    if (migrateSavedModels(loaded?.ai)) await this.saveData(loaded);

    // Deep merge settings
    this.settings = {
      ...DEFAULT_SETTINGS,
      ai: {
        ...DEFAULT_SETTINGS.ai,
        apiKeys: { ...DEFAULT_SETTINGS.ai.apiKeys },
        models: { ...DEFAULT_SETTINGS.ai.models },
      },
      display: { ...DEFAULT_SETTINGS.display },
      assessment: { ...DEFAULT_SETTINGS.assessment },
      history: { ...DEFAULT_SETTINGS.history },
    };

    if (loaded) {
      // Merge AI settings
      if (loaded.ai) {
        this.settings.ai.grokReasoningEffort = loaded.ai.grokReasoningEffort;
        if (loaded.ai.provider) this.settings.ai.provider = loaded.ai.provider;
        if (loaded.ai.apiKeys) {
          this.settings.ai.apiKeys = { ...this.settings.ai.apiKeys, ...loaded.ai.apiKeys };
        }
        if (loaded.ai.models) {
          this.settings.ai.models = { ...this.settings.ai.models, ...loaded.ai.models };
        }
        if (loaded.ai.maxTokens !== undefined) {
          this.settings.ai.maxTokens = loaded.ai.maxTokens;
        }
        if (loaded.ai.temperature !== undefined) {
          this.settings.ai.temperature = loaded.ai.temperature;
        }
        if (loaded.ai.budgetLimit !== undefined) {
          this.settings.ai.budgetLimit = loaded.ai.budgetLimit;
        }
      }

      // Merge display settings
      if (loaded.display) {
        this.settings.display = { ...this.settings.display, ...loaded.display };
      }

      // Merge assessment settings
      if (loaded.assessment) {
        this.settings.assessment = { ...this.settings.assessment, ...loaded.assessment };
      }

      // Merge history settings
      if (loaded.history) {
        this.settings.history = { ...this.settings.history, ...loaded.history };
      }

      // Merge frontmatter key
      if (loaded.frontmatterKey) {
        this.settings.frontmatterKey = loaded.frontmatterKey;
      }
    }
  }

  async saveSettings(): Promise<void> {
    // Preserve assessmentHistory when saving settings
    const existing = (await this.loadData()) ?? {};
    const dataToSave = {
      ...existing,
      ...this.settings,
      ai: { ...existing.ai, ...this.settings.ai, grokReasoningEffort: this.settings.ai.grokReasoningEffort },
    };
    await this.saveData(dataToSave);
    this.updateAIService();
  }

  private initializeAIService(): void {
    this.aiService = initializeAIService({
      provider: this.settings.ai.provider,
      apiKeys: this.settings.ai.apiKeys,
      models: this.settings.ai.models,
    });

    // Register all providers
    const providers: [LLMProviderType, ILLMProvider][] = [
      ['claude', new ClaudeProvider()],
      ['openai', new OpenAIProvider()],
      ['gemini', new GeminiProvider()],
      ['grok', new GrokProvider()],
    ];

    providers.forEach(([type, provider]) => {
      // Set API key if available
      const apiKey = this.settings.ai.apiKeys[type];
      if (apiKey) {
        provider.setApiKey(apiKey);
      }

      // Set model
      const model = resolveModel(type, this.settings.ai.models[type]);
      provider.setModel(model, type === 'grok' ? this.settings.ai.grokReasoningEffort : undefined);

      this.aiService?.registerProvider(type, provider);
    });
  }

  private updateAIService(): void {
    updateAIServiceSettings({
      provider: this.settings.ai.provider,
      apiKeys: this.settings.ai.apiKeys,
      models: this.settings.ai.models,
    });

    // Update provider configurations
    const service = getAIService();
    if (!service) return;

    (['claude', 'openai', 'gemini', 'grok'] as LLMProviderType[]).forEach((type) => {
      const provider = service.getProvider(type);
      if (provider) {
        provider.setApiKey(this.settings.ai.apiKeys[type] ?? '');

        const model = resolveModel(type, this.settings.ai.models[type]);
        provider.setModel(model, type === 'grok' ? this.settings.ai.grokReasoningEffort : undefined);
      }
    });
  }

  getCurrentProvider(): ILLMProvider | undefined {
    return this.aiService?.getCurrentProvider();
  }

  getAIService(): AIService | null {
    return this.aiService;
  }

  getNoteRepository(): ObsidianNoteRepository {
    return this.noteRepository;
  }

  getHistoryService(): AssessmentHistoryService {
    return this.historyService;
  }

  private async assessFromDashboard(params: ObsidianProtocolData): Promise<void> {
    const { vault, workspace } = this.app;
    const path = params.note;
    // Obsidian desktop consumes the vault field during routing.
    if (vault.getName() !== 'secondbrain' || (params.vault !== undefined && params.vault !== vault.getName())) {
      new Notice('대시보드 진단은 secondbrain에서만 사용할 수 있습니다.');
      return;
    }
    if ('path' in params || !path?.startsWith('04_Zettelkasten/') || /[\\:\x00-\x1f]/.test(path)
        || path.split('/').some(part => !part || part === '.' || part === '..')) {
      new Notice('볼트 안의 04_Zettelkasten 상대 경로를 확인하세요.');
      return;
    }
    if (!path.endsWith('.md')) {
      new Notice('마크다운(.md) 노트만 진단할 수 있습니다.');
      return;
    }
    const file = vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile) || file.extension !== 'md' || file.path !== path) {
      new Notice('지정한 노트를 찾을 수 없습니다. 대시보드에서 다시 확인하세요.');
      return;
    }
    if (this.assessing.has(path)) return;
    this.assessing.add(path);
    try {
      await workspace.getLeaf().openFile(file);
      if (this.stopped) return;
      const view = await this.activateView();
      if (this.stopped) return;
      if (!view || workspace.getActiveFile() !== file || file.path !== path || vault.getAbstractFileByPath(path) !== file) {
        new Notice('노트 또는 진단 패널이 바뀌었습니다. 대시보드에서 다시 선택하세요.');
        return;
      }
      const reasons = (params.reasons ?? '').split(',').map(code => dashboardReasons.get(code)).filter(Boolean);
      await view.assessFromDashboard(file, reasons.join(' · '));
    } catch {
      new Notice('노트 또는 진단 패널을 열 수 없습니다. 다시 시도하세요.');
    } finally {
      this.assessing.delete(path);
    }
  }

  async activateView(): Promise<CultivatorView | null> {
    if (this.openingView) return this.openingView;
    try {
      this.openingView = this.revealView();
      return await this.openingView;
    } finally {
      this.openingView = undefined;
    }
  }

  private async revealView(): Promise<CultivatorView | null> {
    const { workspace } = this.app;
    const existing = workspace.getLeavesOfType(VIEW_TYPE_CULTIVATOR)[0];
    const leaf = existing ?? workspace.getRightLeaf(false);
    if (!leaf) return null;
    if (!existing) await leaf.setViewState({ type: VIEW_TYPE_CULTIVATOR, active: true });
    await workspace.revealLeaf(leaf);
    return leaf.view instanceof CultivatorView ? leaf.view : null;
  }

  private async assessCurrentNote(): Promise<void> {
    const activeFile = this.app.workspace.getActiveFile();

    if (!activeFile) {
      new Notice('Please open a note.');
      return;
    }

    if (!this.aiService?.isAvailable()) {
      new Notice('Please complete AI settings first. (Settings → Evergreen Note Cultivator)');
      return;
    }

    try {
      const content = await this.app.vault.read(activeFile);

      if (!content.trim()) {
        new Notice('Note content is empty.');
        return;
      }

      const modal = new AssessmentModal(this.app, this, activeFile);
      modal.open();
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unable to read note.';
      new Notice(`Error: ${message}`);
    }
  }

  private async showGrowthGuide(): Promise<void> {
    const activeFile = this.app.workspace.getActiveFile();

    if (!activeFile) {
      new Notice('Please open a note.');
      return;
    }

    if (!this.aiService?.isAvailable()) {
      new Notice('Please complete AI settings first.');
      return;
    }

    // Open modal with growth guide focus
    const modal = new AssessmentModal(this.app, this, activeFile, 'growth-guide');
    modal.open();
  }

  private async updateMaturity(): Promise<void> {
    const activeFile = this.app.workspace.getActiveFile();

    if (!activeFile) {
      new Notice('Please open a note.');
      return;
    }

    // Open modal with maturity update focus
    const modal = new AssessmentModal(this.app, this, activeFile, 'update-maturity');
    modal.open();
  }
}
