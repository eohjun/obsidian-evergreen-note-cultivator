/**
 * Cultivator View - Sidebar View
 * Sidebar view displaying note maturity and quality information
 */

import { ItemView, WorkspaceLeaf, TFile, Notice } from 'obsidian';
import type EvergreenNoteCultivatorPlugin from '../main';
import { MaturityLevel, QualityScore, NoteAssessment, type NoteData, type AssessmentRecord, type ScoreDelta, type QualityDimensionType } from '../core/domain';
import { AssessNoteQualityUseCase, UpdateMaturityUseCase, type AssessNoteQualityOutput } from '../core/application';
import { AssessmentModal } from './assessment-modal';

export const VIEW_TYPE_CULTIVATOR = 'evergreen-cultivator-view';

// Callout identifier for saved assessments
const ASSESSMENT_CALLOUT_TYPE = 'assessment';
const ASSESSMENT_CALLOUT_BLOCK_REGEX = /(^>[ \t]*\[!assessment\][+-]?.*(?:\r?\n>.*)*)/m;
const dimensionNames = new Map([
  ['원자성', 'Atomicity'], ['연결성', 'Connectivity'], ['명확성', 'Clarity'],
  ['근거', 'Evidence'], ['독창성', 'Originality'],
]);

export class CultivatorView extends ItemView {
  private plugin: EvergreenNoteCultivatorPlugin;
  private currentFile: TFile | null = null;
  private lastAssessment: AssessNoteQualityOutput | null = null;
  private lastDelta: ScoreDelta | null = null;
  private dynamicContentEl: HTMLElement | null = null;
  private isLoadedFromNote: boolean = false;
  private selection = 0;
  private reasons = '';
  private running = false;
  private failure = '';
  private assessButton?: HTMLButtonElement;

  constructor(leaf: WorkspaceLeaf, plugin: EvergreenNoteCultivatorPlugin) {
    super(leaf);
    this.plugin = plugin;
  }

  getViewType(): string {
    return VIEW_TYPE_CULTIVATOR;
  }

  getDisplayText(): string {
    return 'Evergreen Cultivator';
  }

  getIcon(): string {
    return 'sprout';
  }

  async onOpen(): Promise<void> {
    const container = this.containerEl.children[1] as HTMLElement;
    container.empty();
    container.addClass('cultivator-view-container');

    // Register file change listener
    this.registerEvent(
      this.app.workspace.on('file-open', (file) => {
        this.onFileOpen(file);
      })
    );

    // Register metadata change listener (for frontmatter updates)
    this.registerEvent(
      this.app.metadataCache.on('changed', (file) => {
        if (this.currentFile && file.path === this.currentFile.path) {
          this.renderNoteInfo(this.currentFile);
        }
      })
    );

    // Initial render
    const activeFile = this.app.workspace.getActiveFile();
    if (activeFile) {
      await this.onFileOpen(activeFile);
    } else {
      this.renderEmptyState();
    }
  }

  async onClose(): Promise<void> {
    this.selection++;
    this.currentFile = null;
    this.lastAssessment = null;
    this.lastDelta = null;
    this.dynamicContentEl = null;
    this.isLoadedFromNote = false;
  }

  private async onFileOpen(file: TFile | null): Promise<void> {
    if (file && file === this.currentFile) return;
    this.selection++;
    this.currentFile = file;
    this.running = false;
    this.failure = '';
    this.reasons = '';
    this.dynamicContentEl = null;
    this.lastAssessment = null;
    this.lastDelta = null;
    this.isLoadedFromNote = false;

    if (!file) {
      this.renderEmptyState();
      return;
    }

    if (file.extension !== 'md') {
      this.renderNonMarkdownState();
      return;
    }

    await this.renderNoteInfo(file, true);
  }

  private renderEmptyState(): void {
    const container = this.containerEl.children[1] as HTMLElement;
    container.empty();

    const emptyEl = container.createDiv({ cls: 'cultivator-empty' });
    emptyEl.createEl('div', { cls: 'cultivator-icon', text: '🌱' });
    emptyEl.createEl('p', { text: 'Open a note to check its growth status' });
  }

  private renderNonMarkdownState(): void {
    const container = this.containerEl.children[1] as HTMLElement;
    container.empty();

    const emptyEl = container.createDiv({ cls: 'cultivator-empty' });
    emptyEl.createEl('div', { cls: 'cultivator-icon', text: '📄' });
    emptyEl.createEl('p', { text: 'Only available for markdown notes' });
  }

  private async renderNoteInfo(file: TFile, loadSaved = false): Promise<void> {
    const selection = this.selection;
    const container = this.containerEl.children[1] as HTMLElement;
    container.empty();

    // === STATIC SECTION (stays during loading) ===

    // Header with maturity
    const headerEl = container.createDiv({ cls: 'cultivator-header' });

    // Get current maturity from frontmatter
    const cache = this.app.metadataCache.getFileCache(file);
    const maturityValue = cache?.frontmatter?.[this.plugin.settings.frontmatterKey];
    const maturity = maturityValue
      ? MaturityLevel.fromFrontmatter(maturityValue)
      : MaturityLevel.default();

    headerEl.createEl('div', {
      cls: 'cultivator-maturity-icon',
      text: maturity.icon
    });
    headerEl.createEl('h3', {
      cls: 'cultivator-maturity-text',
      text: maturity.displayName
    });
    headerEl.createEl('p', {
      cls: 'cultivator-maturity-desc',
      text: maturity.description
    });

    // Note title
    container.createEl('h4', {
      cls: 'cultivator-note-title',
      text: file.basename
    });

    if (this.reasons) {
      container.createEl('p', { cls: 'cultivator-tip', text: 'Dashboard · ' + this.reasons });
    }

    // Stats section
    const statsEl = container.createDiv({ cls: 'cultivator-stats' });

    // Actions section
    const actionsEl = container.createDiv({ cls: 'cultivator-actions' });

    const assessBtn = actionsEl.createEl('button', {
      cls: 'cultivator-btn cultivator-btn-primary',
      text: '🔍 Assess Quality'
    });
    this.assessButton = assessBtn;
    assessBtn.addEventListener('click', () => {
      if (this.assessButton === assessBtn && this.currentFile === file) void this.runAssessment();
    });

    // === DYNAMIC SECTION (changes during loading/results) ===
    this.dynamicContentEl = container.createDiv({ cls: 'cultivator-dynamic-content' });
    this.renderDynamicContent();

    let content: string;
    try {
      content = await this.app.vault.cachedRead(file);
    } catch {
      return;
    }
    if (file !== this.currentFile) return;
    const wordCount = content.split(/\s+/).filter(w => w.length > 0).length;
    const linkCount = cache?.links?.length ?? 0;
    const tagCount = this.countTags(cache);

    this.renderStat(statsEl, '📝', 'Words', wordCount.toString());
    this.renderStat(statsEl, '🔗', 'Links', linkCount.toString());
    this.renderStat(statsEl, '🏷️', 'Tags', tagCount.toString());

    if (loadSaved && selection === this.selection) {
      const block = content.match(ASSESSMENT_CALLOUT_BLOCK_REGEX)?.[1];
      if (block) {
        this.lastAssessment = this.parseAssessmentCallout(block);
        this.isLoadedFromNote = !!this.lastAssessment;
        this.renderDynamicContent();
      }
    }
  }

  private renderDynamicContent(): void {
    if (!this.dynamicContentEl) return;
    this.dynamicContentEl.empty();

    if (this.assessButton) {
      this.assessButton.disabled = this.running;
      this.assessButton.textContent = this.failure ? 'Retry' : '🔍 Assess Quality';
    }
    if (this.running) return this.renderLoadingInDynamicArea();
    if (this.failure) {
      this.dynamicContentEl.createEl('p', { cls: 'cultivator-tip', text: this.failure });
      return;
    }

    // Assessment results (if available)
    if (this.lastAssessment?.assessment) {
      // Show "loaded from note" indicator if applicable
      if (this.isLoadedFromNote) {
        const loadedIndicator = this.dynamicContentEl.createDiv({ cls: 'cultivator-loaded-indicator' });
        loadedIndicator.createEl('span', { text: '📂 Loaded saved assessment' });
      }

      this.renderAssessmentResults(this.dynamicContentEl, this.lastAssessment);
      this.renderGrowthGuideSection(this.dynamicContentEl);

      // Save button
      const saveActionsEl = this.dynamicContentEl.createDiv({ cls: 'cultivator-save-actions' });
      const saveBtn = saveActionsEl.createEl('button', {
        cls: 'cultivator-btn cultivator-btn-save',
        text: '📝 Save to Note'
      });
      const result = this.lastAssessment;
      saveBtn.addEventListener('click', () => {
        if (result === this.lastAssessment) void this.saveAssessmentToNote();
      });
    } else {
      // Default hint
      const guideEl = this.dynamicContentEl.createDiv({ cls: 'cultivator-guide' });
      guideEl.createEl('h4', { text: '🌱 Growth Guide' });
      const tipEl = guideEl.createDiv({ cls: 'cultivator-tip' });
      tipEl.createEl('p', {
        text: 'Run a quality assessment to receive specific guidance for growing to the next stage.'
      });
    }
  }

  private renderLoadingInDynamicArea(): void {
    if (!this.dynamicContentEl) return;
    this.dynamicContentEl.empty();

    const loadingEl = this.dynamicContentEl.createDiv({ cls: 'cultivator-loading' });

    // Spinner element - using a wrapper for better control
    const spinnerWrapper = loadingEl.createDiv({ cls: 'cultivator-spinner-wrapper' });
    spinnerWrapper.createDiv({ cls: 'cultivator-spinner' });

    loadingEl.createEl('p', {
      cls: 'cultivator-loading-text',
      text: 'AI is evaluating note quality...'
    });
  }

  private renderStat(container: HTMLElement, icon: string, label: string, value: string): void {
    const statEl = container.createDiv({ cls: 'cultivator-stat' });
    statEl.createEl('span', { cls: 'cultivator-stat-icon', text: icon });
    statEl.createEl('span', { cls: 'cultivator-stat-label', text: label });
    statEl.createEl('span', { cls: 'cultivator-stat-value', text: value });
  }

  private countTags(cache: ReturnType<typeof this.app.metadataCache.getFileCache>): number {
    let count = 0;

    if (cache?.frontmatter?.tags) {
      const fmTags = cache.frontmatter.tags;
      if (Array.isArray(fmTags)) {
        count += fmTags.length;
      } else if (typeof fmTags === 'string') {
        count += 1;
      }
    }

    if (cache?.tags) {
      count += cache.tags.length;
    }

    return count;
  }

  private async buildNoteData(file: TFile): Promise<NoteData> {
    const content = await this.app.vault.cachedRead(file);
    const cache = this.app.metadataCache.getFileCache(file);
    const maturityValue = cache?.frontmatter?.[this.plugin.settings.frontmatterKey];

    const tags = cache?.frontmatter?.tags;
    return {
      id: file.path,
      path: file.path,
      basename: file.basename,
      content,
      metadata: {
        title: file.basename,
        tags: Array.isArray(tags) ? tags : typeof tags === 'string' ? [tags] : [],
        growthStage: maturityValue,
      },
    };
  }

  private getExistingLinks(file: TFile): string[] {
    const cache = this.app.metadataCache.getFileCache(file);
    return cache?.links?.map(link => link.link) ?? [];
  }

  private getBacklinks(file: TFile): string[] {
    const resolvedLinks = this.app.metadataCache.resolvedLinks;
    const backlinks: string[] = [];

    for (const [sourcePath, links] of Object.entries(resolvedLinks)) {
      if (links[file.path] !== undefined && sourcePath !== file.path) {
        backlinks.push(sourcePath);
      }
    }

    return backlinks;
  }

  async assessFromDashboard(file: TFile, reasons: string): Promise<void> {
    if (this.currentFile !== file) await this.onFileOpen(file);
    if (this.currentFile !== file || this.running) return;
    this.reasons = reasons;
    void this.renderNoteInfo(file);
    await this.runAssessment();
  }

  private async runAssessment(): Promise<void> {
    const file = this.currentFile;
    if (!file || this.running) return;
    const path = file.path;
    const selection = ++this.selection;
    const current = () => selection === this.selection && file.path === path
      && this.app.vault.getAbstractFileByPath(path) === file;
    this.running = true;
    this.failure = '';
    this.lastAssessment = null;
    this.lastDelta = null;
    this.isLoadedFromNote = false;
    this.renderDynamicContent();

    try {
      const ai = this.plugin.getAIService();
      const provider = ai?.getCurrentProvider();
      if (!provider || !ai?.isAvailable()) {
        this.failure = 'Set an API key in Evergreen Note Cultivator settings.';
        return;
      }
      const note = await this.buildNoteData(file);
      if (!current()) return;
      const result = await new AssessNoteQualityUseCase(provider).execute({
        note, existingLinks: this.getExistingLinks(file), backlinks: this.getBacklinks(file),
      });
      if (!current()) return;
      if (!result.assessment) {
        // Provider errors can contain request details. Display only known causes.
        const error = result.error ?? '';
        if (note.content.trim().length < 50) this.failure = 'Note too short. Use at least 50 characters.';
        else if (/429|rate limit|요청 한도/i.test(error)) this.failure = 'Rate limit reached. Try again later.';
        else if (/401|403|API 키/.test(error)) this.failure = 'Check your API key and permissions.';
        else if (/timeout|timed out|시간이 초과/i.test(error)) this.failure = 'AI request timed out.';
        else if (result.rawResponse) this.failure = 'Invalid AI response. Check the model.';
        else this.failure = 'AI request failed. Check the key, model and connection.';
        return;
      }

      this.lastAssessment = result;
      if (this.plugin.settings.history.enabled) {
        const record = this.buildAssessmentRecord(result.assessment);
        const history = this.plugin.getHistoryService();
        this.lastDelta = history.calculateDelta(path, record);
        await history.addRecord(record);
      }
      if (current()) new Notice('✅ Assessment complete!');
    } catch {
      if (current()) {
        if (this.lastAssessment) new Notice('진단을 마쳤지만 평가 이력을 저장하지 못했습니다.');
        else this.failure = 'Assessment failed. Check the note and AI settings.';
      }
    } finally {
      if (selection === this.selection) {
        this.running = false;
        if (!current()) {
          this.lastAssessment = null;
          this.failure = 'Note changed. Reopen the note.';
        }
        this.renderDynamicContent();
      }
    }
  }

  private renderAssessmentResults(container: HTMLElement, result: AssessNoteQualityOutput): void {
    if (!result.assessment) return;

    const resultsEl = container.createDiv({ cls: 'cultivator-results' });
    resultsEl.createEl('h4', { text: '📊 Assessment Results' });

    const assessment = result.assessment;
    const qualityScore = assessment.qualityScore;

    // Overall score
    const scoreEl = resultsEl.createDiv({ cls: 'cultivator-score' });
    const scoreValueEl = scoreEl.createEl('span', { cls: 'cultivator-score-value', text: `${qualityScore.totalScore}pts` });
    if (this.lastDelta && this.lastDelta.totalDelta !== 0) {
      this.renderDeltaBadge(scoreValueEl, this.lastDelta.totalDelta);
    }
    scoreEl.createEl('span', { cls: 'cultivator-score-grade', text: qualityScore.getGrade() });

    // Dimension scores
    const dimensionsEl = resultsEl.createDiv({ cls: 'cultivator-dimensions' });

    qualityScore.getAllDimensions().forEach(dim => {
      const dimDelta = this.lastDelta?.dimensionDeltas[dim.type as QualityDimensionType] ?? null;
      this.renderDimensionBar(dimensionsEl, dim, dimDelta);
    });

    // Recommended maturity with update button (inline layout)
    const recommendedMaturity = assessment.recommendedMaturity;
    if (recommendedMaturity) {
      const recEl = resultsEl.createDiv({ cls: 'cultivator-recommendation' });

      // Left side: label and value
      const recLeftEl = recEl.createDiv({ cls: 'cultivator-recommendation-left' });
      recLeftEl.createEl('span', {
        cls: 'cultivator-recommendation-label',
        text: 'Recommended:'
      });
      recLeftEl.createEl('span', {
        cls: 'cultivator-recommendation-value',
        text: `${recommendedMaturity.icon} ${recommendedMaturity.displayName}`
      });

      // Right side: button or match indicator
      const cache = this.app.metadataCache.getFileCache(this.currentFile!);
      const currentMaturityValue = cache?.frontmatter?.[this.plugin.settings.frontmatterKey];
      const currentMaturity = currentMaturityValue
        ? MaturityLevel.fromFrontmatter(currentMaturityValue)
        : MaturityLevel.default();

      if (currentMaturity.level !== recommendedMaturity.level) {
        const updateBtn = recEl.createEl('button', {
          cls: 'cultivator-btn-update',
          text: 'Update'
        });
        updateBtn.addEventListener('click', () => {
          if (result === this.lastAssessment) void this.updateMaturityToRecommended(recommendedMaturity);
        });
      } else {
        recEl.createEl('span', {
          cls: 'cultivator-recommendation-match',
          text: '✓ Match'
        });
      }
    }
  }

  private async updateMaturityToRecommended(targetMaturity: MaturityLevel): Promise<void> {
    if (!this.currentFile) return;

    try {
      // Get current maturity
      const cache = this.app.metadataCache.getFileCache(this.currentFile);
      const currentMaturityValue = cache?.frontmatter?.[this.plugin.settings.frontmatterKey];
      const currentMaturity = currentMaturityValue
        ? MaturityLevel.fromFrontmatter(currentMaturityValue)
        : MaturityLevel.default();

      const useCase = new UpdateMaturityUseCase(this.plugin.getNoteRepository());

      const result = await useCase.execute({
        noteId: this.currentFile.path,
        currentMaturity: currentMaturity,
        targetMaturity: targetMaturity,
        forceUpdate: true, // Allow any level change based on recommendation
      });

      if (result.success) {
        new Notice(`✅ Maturity updated to ${targetMaturity.icon} ${targetMaturity.displayName}.`);
        // Re-render the entire view to reflect the change
        if (this.currentFile) await this.renderNoteInfo(this.currentFile);
      } else {
        new Notice(`❌ Update failed: ${result.error ?? 'Unknown error'}`);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      new Notice(`❌ Error: ${message}`);
    }
  }

  private renderDimensionBar(
    container: HTMLElement,
    dim: { icon: string; displayName: string; score: number },
    delta?: number | null,
  ): void {
    const barContainer = container.createDiv({ cls: 'cultivator-dimension' });

    const labelEl = barContainer.createDiv({ cls: 'cultivator-dimension-label' });
    labelEl.createEl('span', { text: `${dim.icon} ${dim.displayName}` });
    const scoreSpan = labelEl.createEl('span', { text: `${dim.score}pts` });
    if (delta && delta !== 0) {
      this.renderDeltaBadge(scoreSpan, delta);
    }

    const barBg = barContainer.createDiv({ cls: 'cultivator-dimension-bar-bg' });
    const barFill = barBg.createDiv({ cls: 'cultivator-dimension-bar-fill' });
    barFill.style.width = `${dim.score}%`;

    // Color based on score
    if (dim.score >= 80) {
      barFill.addClass('cultivator-bar-excellent');
    } else if (dim.score >= 60) {
      barFill.addClass('cultivator-bar-good');
    } else if (dim.score >= 40) {
      barFill.addClass('cultivator-bar-fair');
    } else {
      barFill.addClass('cultivator-bar-poor');
    }
  }

  private renderGrowthGuideSection(container: HTMLElement): void {
    const guideEl = container.createDiv({ cls: 'cultivator-guide' });
    guideEl.createEl('h4', { text: '🌱 Growth Guide' });

    // Check if we have assessment results with improvements
    if (this.lastAssessment?.assessment?.improvements && this.lastAssessment.assessment.improvements.length > 0) {
      this.renderImprovementsList(guideEl, this.lastAssessment.assessment.improvements);
    } else {
      const tipEl = guideEl.createDiv({ cls: 'cultivator-tip' });
      tipEl.createEl('p', {
        text: 'No improvement suggestions. Excellent note!'
      });
    }
  }

  private renderImprovementsList(container: HTMLElement, improvements: readonly {
    dimension: string;
    priority: 'high' | 'medium' | 'low';
    suggestion: string;
    example?: string;
  }[]): void {
    const listEl = container.createDiv({ cls: 'cultivator-improvements' });

    improvements.forEach((imp, index) => {
      const itemEl = listEl.createDiv({ cls: 'cultivator-improvement-item' });

      // Priority indicator
      const priorityIcon = imp.priority === 'high' ? '🔴' : imp.priority === 'medium' ? '🟡' : '🟢';
      const priorityText = imp.priority === 'high' ? 'High' : imp.priority === 'medium' ? 'Medium' : 'Low';

      // Header with dimension and priority
      const headerEl = itemEl.createDiv({ cls: 'cultivator-improvement-header' });
      headerEl.createEl('span', { cls: 'cultivator-improvement-number', text: `${index + 1}` });
      headerEl.createEl('span', { cls: 'cultivator-improvement-dimension', text: imp.dimension });
      headerEl.createEl('span', {
        cls: `cultivator-improvement-priority cultivator-priority-${imp.priority}`,
        text: `${priorityIcon} ${priorityText}`
      });

      // Suggestion
      itemEl.createEl('p', {
        cls: 'cultivator-improvement-suggestion',
        text: imp.suggestion
      });

      // Example if available
      if (imp.example) {
        const exampleEl = itemEl.createDiv({ cls: 'cultivator-improvement-example' });
        exampleEl.createEl('span', { cls: 'cultivator-example-label', text: '💡 Example: ' });
        exampleEl.createEl('span', { text: imp.example });
      }

      // Details link → opens modal on Dimensions tab
      const detailsLink = itemEl.createEl('a', {
        cls: 'cultivator-details-link',
        text: 'Details →',
      });
      detailsLink.addEventListener('click', (e) => {
        e.preventDefault();
        if (this.currentFile) {
          const modal = new AssessmentModal(this.app, this.plugin, this.currentFile);
          modal.open();
        }
      });
    });
  }

  // ============================================
  // History Helpers
  // ============================================

  private buildAssessmentRecord(assessment: NoteAssessment): AssessmentRecord {
    const dimensionScores: Record<string, number> = {};
    for (const dim of assessment.qualityScore.getAllDimensions()) {
      dimensionScores[dim.type] = dim.score;
    }

    return {
      id: assessment.id,
      notePath: assessment.notePath,
      totalScore: assessment.qualityScore.totalScore,
      dimensionScores: dimensionScores as Record<QualityDimensionType, number>,
      maturityLevel: assessment.currentMaturity.level,
      assessedAt: assessment.assessedAt.getTime(),
    };
  }

  private renderDeltaBadge(container: HTMLElement, delta: number): void {
    if (delta === 0) return;

    container.createEl('span', {
      cls: `cultivator-delta ${delta > 0 ? 'cultivator-delta-positive' : 'cultivator-delta-negative'}`,
      text: delta > 0 ? `+${delta}` : `${delta}`,
    });
  }

  // ============================================
  // Assessment Persistence (Save/Load from Note)
  // ============================================

  private generateAssessmentCallout(): string {
    if (!this.lastAssessment?.assessment) return '';

    const assessment = this.lastAssessment.assessment;
    const qualityScore = assessment.qualityScore;
    const date = new Date().toISOString().split('T')[0];

    const lines: string[] = [];
    lines.push(`> [!${ASSESSMENT_CALLOUT_TYPE}]- 📊 Quality Assessment Results (${date})`);
    lines.push(`> **Total Score**: ${qualityScore.totalScore}pts (${qualityScore.getGrade()})`);

    if (assessment.recommendedMaturity) {
      lines.push(`> **Recommended Maturity**: ${assessment.recommendedMaturity.icon} ${assessment.recommendedMaturity.displayName}`);
    }

    lines.push(`>`);
    lines.push(`> | Dimension | Score | Feedback |`);
    lines.push(`> |-----------|-------|----------|`);

    assessment.improvements.forEach(imp => {
      // Escape pipe characters in feedback
      const feedback = imp.suggestion.replace(/\|/g, '\\|').replace(/\n/g, ' ');
      const truncatedFeedback = feedback.length > 100 ? feedback.substring(0, 100) + '...' : feedback;
      lines.push(`> | ${imp.dimension} | ${this.getScoreForDimension(imp.dimension)}pts | ${truncatedFeedback} |`);
    });

    return lines.join('\n');
  }

  private getScoreForDimension(dimensionName: string): number {
    if (!this.lastAssessment?.assessment) return 0;

    const qualityScore = this.lastAssessment.assessment.qualityScore;
    const dimensions = qualityScore.getAllDimensions();

    const name = dimensionNames.get(dimensionName) ?? dimensionName;
    const dim = dimensions.find(d => d.displayName === name);
    return dim?.score ?? 0;
  }

  private async saveAssessmentToNote(): Promise<void> {
    if (!this.currentFile || !this.lastAssessment?.assessment) {
      new Notice('No assessment results to save.');
      return;
    }

    try {
      const callout = this.generateAssessmentCallout();
      if (!callout) {
        new Notice('Failed to generate callout.');
        return;
      }

      const { vault } = this.app;
      const file = this.currentFile;
      const result = this.lastAssessment;
      const path = this.lastAssessment.assessment.notePath;
      let updated = false;
      await vault.process(file, content => {
        if (file.path !== path || vault.getAbstractFileByPath(path) !== file) throw new Error('Note changed');
        const eol = content.includes('\r\n') ? '\r\n' : '\n';
        const block = callout.split('\n').join(eol);
        updated = ASSESSMENT_CALLOUT_BLOCK_REGEX.test(content);
        return updated
          ? content.replace(ASSESSMENT_CALLOUT_BLOCK_REGEX, () => block)
          : content.replace(/(?:\r?\n)+$/, '') + eol + eol + block + eol;
      });
      if (this.lastAssessment === result) this.isLoadedFromNote = true;
      new Notice(updated ? '✅ Assessment results updated.' : '✅ Assessment results saved to note.');
    } catch {
      new Notice('평가 결과를 저장하지 못했습니다. 노트와 Obsidian 버전을 확인하세요.');
    }
  }

  private parseAssessmentCallout(calloutBlock: string): AssessNoteQualityOutput | null {
    try {
      const lines = calloutBlock.split('\n').map(l => l.replace(/^>\s?/, ''));

      // Parse total score from line like "**Total Score**: 72pts (Good)"
      const totalScoreLine = lines.find(l => l.includes('**Total Score**'));
      const totalScoreMatch = totalScoreLine?.match(/(\d+)pts/);
      const totalScore = totalScoreMatch ? parseInt(totalScoreMatch[1]) : 0;

      // Parse recommended maturity
      const maturityLine = lines.find(l => l.includes('**Recommended Maturity**'));
      let recommendedMaturity: MaturityLevel | null = null;
      if (maturityLine) {
        if (maturityLine.includes('Evergreen')) recommendedMaturity = MaturityLevel.create('evergreen');
        else if (maturityLine.includes('Tree')) recommendedMaturity = MaturityLevel.create('tree');
        else if (maturityLine.includes('Sprout')) recommendedMaturity = MaturityLevel.create('sprout');
        else recommendedMaturity = MaturityLevel.create('seed');
      }

      // Parse dimension scores from table
      const tableLines = lines.filter(l => l.startsWith('|') && !l.includes('---') && !l.includes('Dimension'));
      const improvements: { dimension: string; priority: 'high' | 'medium' | 'low'; suggestion: string }[] = [];
      const dimensionScores: Record<string, { score: number; feedback: string }> = {};

      tableLines.forEach(line => {
        const cells = line.split('|').map(c => c.trim()).filter(c => c);
        if (cells.length >= 3) {
          const dimension = cells[0];
          const scoreMatch = cells[1].match(/(\d+)/);
          const score = scoreMatch ? parseInt(scoreMatch[1]) : 0;
          const feedback = cells[2].replace(/\\\|/g, '|');

          dimensionScores[dimensionNames.get(dimension) ?? dimension] = { score, feedback };

          const priority: 'high' | 'medium' | 'low' =
            score >= 80 ? 'low' : score >= 60 ? 'medium' : 'high';

          improvements.push({ dimension, priority, suggestion: feedback });
        }
      });

      // Build a minimal assessment object for display
      const qualityScore = QualityScore.fromScores({
        atomicity: dimensionScores['Atomicity'] || { score: 0, feedback: '' },
        connectivity: dimensionScores['Connectivity'] || { score: 0, feedback: '' },
        clarity: dimensionScores['Clarity'] || { score: 0, feedback: '' },
        evidence: dimensionScores['Evidence'] || { score: 0, feedback: '' },
        originality: dimensionScores['Originality'] || { score: 0, feedback: '' },
      });

      const currentMaturity = MaturityLevel.default();

      const assessment = NoteAssessment.create({
        noteId: this.currentFile?.path ?? '',
        notePath: this.currentFile?.path ?? '',
        qualityScore,
        currentMaturity,
        improvements,
        splitSuggestion: null,
      });

      return { assessment };
    } catch (error) {
      console.error('Failed to parse assessment callout:', error);
      return null;
    }
  }
}
