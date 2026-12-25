import type { PromptTemplate } from '@by-assistant/shared';
import { BookmarkCheck, Pencil, Play, Plus, Save, Trash2, X } from 'lucide-react';
import { useEffect, useState } from 'react';

interface TemplatesModalProps {
  open: boolean;
  templates: PromptTemplate[];
  onClose: () => void;
  onCreateTemplate: (input: {
    title: string;
    category?: string;
    prompt: string;
  }) => Promise<void>;
  onUpdateTemplate: (
    id: string,
    patch: Partial<Pick<PromptTemplate, 'title' | 'category' | 'prompt'>>,
  ) => Promise<void>;
  onDeleteTemplate: (id: string) => Promise<void>;
  onRunTemplate: (prompt: string) => void;
}

const SUGGESTED_CATEGORIES = ['Jira', 'OpenSearch', 'InfluxDB', 'Concourse', 'GitLab', 'Genel'];

export function TemplatesModal({
  open,
  templates,
  onClose,
  onCreateTemplate,
  onUpdateTemplate,
  onDeleteTemplate,
  onRunTemplate,
}: TemplatesModalProps) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [category, setCategory] = useState('Jira');
  const [prompt, setPrompt] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const resetForm = () => {
    setEditingId(null);
    setTitle('');
    setCategory('Jira');
    setPrompt('');
  };

  const startEdit = (tpl: PromptTemplate) => {
    setEditingId(tpl.id);
    setTitle(tpl.title);
    setCategory(tpl.category ?? '');
    setPrompt(tpl.prompt);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || !prompt.trim() || saving) return;
    setSaving(true);
    try {
      if (editingId) {
        await onUpdateTemplate(editingId, {
          title: title.trim(),
          category: category.trim(),
          prompt: prompt.trim(),
        });
      } else {
        await onCreateTemplate({
          title: title.trim(),
          category: category.trim() || undefined,
          prompt: prompt.trim(),
        });
      }
      resetForm();
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
    >
      <div className="flex max-h-[88vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-slate-800 bg-slate-950 shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-800 px-5 py-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-cyan-500/15 text-cyan-400">
              <BookmarkCheck className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-base font-semibold text-slate-100">
                Hazır Prompt Şablonları
              </h2>
              <p className="text-xs text-slate-400">
                Tekrarlı işler için şablon oluşturun; sohbetten tek tıkla doğrudan çalıştırın.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-800 hover:text-slate-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 space-y-5 overflow-y-auto p-5">
          <form
            onSubmit={handleSubmit}
            className="space-y-3 rounded-xl border border-slate-800 bg-slate-900/70 p-4"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-300">
                {editingId ? 'Şablonu Düzenle' : 'Yeni Şablon Ekle'}
              </h3>
              {editingId && (
                <button
                  type="button"
                  onClick={resetForm}
                  className="text-xs text-slate-400 hover:text-slate-200"
                >
                  İptal
                </button>
              )}
            </div>

            <div className="grid gap-3 sm:grid-cols-3">
              <div className="sm:col-span-2">
                <label className="mb-1 block text-xs text-slate-400">Şablon Başlığı</label>
                <input
                  type="text"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="Örn: UA2 Ticketlarını Getir"
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 placeholder-slate-500 outline-none focus:border-cyan-500"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs text-slate-400">Kategori</label>
                <input
                  type="text"
                  list="template-category-suggestions"
                  value={category}
                  onChange={(e) => setCategory(e.target.value)}
                  placeholder="Jira, OpenSearch..."
                  className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 placeholder-slate-500 outline-none focus:border-cyan-500"
                />
                <datalist id="template-category-suggestions">
                  {SUGGESTED_CATEGORIES.map((c) => (
                    <option key={c} value={c} />
                  ))}
                </datalist>
              </div>
            </div>

            <div>
              <label className="mb-1 block text-xs text-slate-400">
                Gönderilecek Prompt Metni
              </label>
              <textarea
                rows={3}
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                placeholder="Örn: UA2 takımı altında açık ve yüksek öncelikli filtresi ile olan Jira kartlarını getir, durumlarına göre özetle."
                className="w-full resize-y rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100 placeholder-slate-500 outline-none focus:border-cyan-500"
              />
            </div>

            <div className="flex justify-end">
              <button
                type="submit"
                disabled={!title.trim() || !prompt.trim() || saving}
                className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-600 px-3.5 py-2 text-xs font-medium text-white transition hover:bg-cyan-500 disabled:cursor-not-allowed disabled:opacity-40"
              >
                {editingId ? <Save className="h-3.5 w-3.5" /> : <Plus className="h-3.5 w-3.5" />}
                {editingId ? 'Değişiklikleri Kaydet' : 'Şablon Ekle'}
              </button>
            </div>
          </form>

          <div className="space-y-2.5">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                Kayıtlı Şablonlar ({templates.length})
              </h3>
            </div>

            {templates.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-800 px-4 py-8 text-center text-xs text-slate-500">
                Henüz kayıtlı şablon yok. Yukarıdaki formdan ilk şablonunuzu ekleyin.
              </div>
            ) : (
              <div className="space-y-2">
                {templates.map((tpl) => (
                  <div
                    key={tpl.id}
                    className={`rounded-xl border p-3.5 transition ${
                      editingId === tpl.id
                        ? 'border-cyan-500/60 bg-cyan-950/20'
                        : 'border-slate-800 bg-slate-900/50 hover:border-slate-700'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-medium text-slate-100">
                            {tpl.title}
                          </span>
                          {tpl.category && (
                            <span className="rounded-full bg-slate-800 px-2 py-0.5 text-[10px] font-medium text-cyan-300">
                              {tpl.category}
                            </span>
                          )}
                        </div>
                        <p className="mt-1 whitespace-pre-wrap text-xs leading-relaxed text-slate-400">
                          {tpl.prompt}
                        </p>
                      </div>

                      <div className="flex shrink-0 items-center gap-1">
                        <button
                          type="button"
                          title="Aktif sohbette hemen çalıştır"
                          onClick={() => {
                            onRunTemplate(tpl.prompt);
                            onClose();
                          }}
                          className="inline-flex items-center gap-1 rounded-lg bg-cyan-600/20 px-2.5 py-1.5 text-xs font-medium text-cyan-300 transition hover:bg-cyan-600 hover:text-white"
                        >
                          <Play className="h-3 w-3 fill-current" />
                          Çalıştır
                        </button>
                        <button
                          type="button"
                          title="Düzenle"
                          onClick={() => startEdit(tpl)}
                          className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-800 hover:text-slate-100"
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          title="Sil"
                          onClick={() => {
                            if (editingId === tpl.id) resetForm();
                            void onDeleteTemplate(tpl.id);
                          }}
                          className="rounded-lg p-1.5 text-slate-400 transition hover:bg-rose-500/15 hover:text-rose-400"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
