import { Router } from 'express';
import type { ModelOption } from '@by-assistant/shared';
import { z } from 'zod';
import { fetchLiteLLMModels } from '../agent/litellm.js';
import { getCopilotConfig } from '../env.js';
import { DataStore, DEFAULT_SYSTEM_PROMPT } from '../store/dataStore.js';

const UpdateSettingsSchema = z.object({
  systemPrompt: z.string().optional(),
  approvalMode: z.enum(['ask', 'auto']).optional(),
  activeModel: z.string().optional(),
  agentMode: z.enum(['single', 'orchestrator']).optional(),
  subagentModel: z.string().optional(),
  autoLearn: z.boolean().optional(),
  resetSystemPrompt: z.boolean().optional(),
});

const NoteCategorySchema = z.enum([
  'local_git',
  'jira',
  'apigw',
  'confluence',
  'outlook',
  'services',
  'general',
]);

const CreateNoteSchema = z.object({
  title: z.string().min(1),
  category: NoteCategorySchema,
  content: z.string().min(1),
  enabled: z.boolean().optional(),
  tags: z.array(z.string()).optional(),
  pinned: z.boolean().optional(),
  source: z.enum(['user', 'assistant']).optional(),
});

const UpdateNoteSchema = z.object({
  title: z.string().min(1).optional(),
  category: NoteCategorySchema.optional(),
  content: z.string().min(1).optional(),
  enabled: z.boolean().optional(),
  tags: z.array(z.string()).optional(),
  pinned: z.boolean().optional(),
  source: z.enum(['user', 'assistant']).optional(),
});

const CreateTemplateSchema = z.object({
  title: z.string().min(1),
  category: z.string().optional(),
  prompt: z.string().min(1),
});

const UpdateTemplateSchema = z.object({
  title: z.string().min(1).optional(),
  category: z.string().optional(),
  prompt: z.string().min(1).optional(),
});

export function createConfigRouter(dataStore: DataStore): Router {
  const router = Router();

  router.get('/models', async (_req, res) => {
    const litellm = await fetchLiteLLMModels();
    const copilot = getCopilotConfig();

    const modelOptions: ModelOption[] = [
      ...litellm.models.map((m) => ({
        id: m,
        label: m,
        provider: 'litellm' as const,
        model: m,
      })),
      ...(copilot.enabled
        ? copilot.models.map((m) => ({
            id: `copilot:${m}`,
            label: `${m} (Copilot CLI)`,
            provider: 'copilot' as const,
            model: m,
          }))
        : []),
    ];

    res.json({
      ...litellm,
      modelOptions,
      providers: {
        litellm: {
          configured: litellm.configured,
          models: litellm.models,
        },
        copilot: {
          enabled: copilot.enabled,
          available: copilot.available,
          cliPath: copilot.cliPath,
          models: copilot.models,
        },
      },
    });
  });

  router.get('/settings', (_req, res) => {
    res.json({
      settings: dataStore.getSettings(),
      defaultSystemPrompt: DEFAULT_SYSTEM_PROMPT,
    });
  });

  router.put('/settings', async (req, res) => {
    const parsed = UpdateSettingsSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.message });
      return;
    }

    const patch = { ...parsed.data };
    if (patch.resetSystemPrompt) {
      patch.systemPrompt = DEFAULT_SYSTEM_PROMPT;
    }

    const settings = await dataStore.updateSettings(patch);
    res.json({ settings });
  });

  router.get('/notes', (_req, res) => {
    res.json({ notes: dataStore.listNotes() });
  });

  router.post('/notes', async (req, res) => {
    const parsed = CreateNoteSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.message });
      return;
    }
    const note = await dataStore.createNote(parsed.data);
    res.status(201).json({ note });
  });

  router.put('/notes/:id', async (req, res) => {
    const parsed = UpdateNoteSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.message });
      return;
    }
    const note = await dataStore.updateNote(req.params.id, parsed.data);
    if (!note) {
      res.status(404).json({ error: 'Not bulunamadı.' });
      return;
    }
    res.json({ note });
  });

  router.delete('/notes/:id', async (req, res) => {
    const deleted = await dataStore.deleteNote(req.params.id);
    if (!deleted) {
      res.status(404).json({ error: 'Not bulunamadı.' });
      return;
    }
    res.json({ ok: true });
  });

  router.get('/templates', (_req, res) => {
    res.json({ templates: dataStore.listTemplates() });
  });

  router.post('/templates', async (req, res) => {
    const parsed = CreateTemplateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.message });
      return;
    }
    const template = await dataStore.createTemplate(parsed.data);
    res.status(201).json({ template });
  });

  router.put('/templates/:id', async (req, res) => {
    const parsed = UpdateTemplateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.message });
      return;
    }
    const template = await dataStore.updateTemplate(req.params.id, parsed.data);
    if (!template) {
      res.status(404).json({ error: 'Şablon bulunamadı.' });
      return;
    }
    res.json({ template });
  });

  router.delete('/templates/:id', async (req, res) => {
    const deleted = await dataStore.deleteTemplate(req.params.id);
    if (!deleted) {
      res.status(404).json({ error: 'Şablon bulunamadı.' });
      return;
    }
    res.json({ ok: true });
  });

  return router;
}
