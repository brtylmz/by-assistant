import type { AppSettings, NoteCategory, UserNote } from '@by-assistant/shared';
import { Plus, RotateCcw, Save, StickyNote, Trash2, X } from 'lucide-react';
import { useEffect, useState } from 'react';

interface NotesPromptModalProps {
  open: boolean;
  settings: AppSettings;
  notes: UserNote[];
  onClose: () => void;
  onSaveSystemPrompt: (systemPrompt: string) => Promise<void>;
  onResetSystemPrompt: () => Promise<void>;
  onCreateNote: (input: {
    title: string;
    category: NoteCategory;
    content: string;
    enabled: boolean;
  }) => Promise<void>;
  onUpdateNote: (
    id: string,
    patch: Partial<Omit<UserNote, 'id' | 'updatedAt'>>,
  ) => Promise<void>;
  onDeleteNote: (id: string) => Promise<void>;
}

const CATEGORIES: Array<{ id: NoteCategory | 'all'; label: string }> = [
  { id: 'all', label: 'Tümü' },
  { id: 'local_git', label: 'Lokal & Git Standartları' },
  { id: 'jira', label: 'Jira & Board Eşleşmeleri' },
  { id: 'apigw', label: 'API Gateway' },
  { id: 'confluence', label: 'Confluence' },
  { id: 'general', label: 'Genel' },
];

export function NotesPromptModal({
  open,
  settings,
  notes,
  onClose,
  onSaveSystemPrompt,
  onResetSystemPrompt,
  onCreateNote,
  onUpdateNote,
  onDeleteNote,
}: NotesPromptModalProps) {
  const [tab, setTab] = useState<'notes' | 'prompt'>('notes');
  const [promptDraft, setPromptDraft] = useState(settings.systemPrompt);
  const [savingPrompt, setSavingPrompt] = useState(false);

  const [filterCat, setFilterCat] = useState<NoteCategory | 'all'>('all');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [category, setCategory] = useState<NoteCategory>('local_git');
  const [content, setContent] = useState('');
  const [savingNote, setSavingNote] = useState(false);

  useEffect(() => {
    setPromptDraft(settings.systemPrompt);
  }, [settings.systemPrompt]);

  if (!open) return null;

  const filteredNotes =
    filterCat === 'all' ? notes : notes.filter((n) => n.category === filterCat);

  const resetForm = () => {
    setEditingId(null);
    setTitle('');
    setCategory('local_git');
    setContent('');
  };

  const startEdit = (note: UserNote) => {
    setEditingId(note.id);
    setTitle(note.title);
    setCategory(note.category);
    setContent(note.content);
  };

  const handleSaveNote = async () => {
    if (!title.trim() || !content.trim()) return;
    setSavingNote(true);
    try {
      if (editingId) {
        await onUpdateNote(editingId, {
          title: title.trim(),
          category,
          content: content.trim(),
        });
      } else {
        await onCreateNote({
          title: title.trim(),
          category,
          content: content.trim(),
          enabled: true,
        });
      }
      resetForm();
    } finally {
      setSavingNote(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs">
      <div className="flex max-h-[88vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-slate-800 bg-slate-900 shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-800 px-5 py-4">
          <div className="flex items-center gap-2.5">
            <StickyNote className="h-5 w-5 text-amber-400" />
            <div>
              <h2 className="text-base font-semibold text-slate-100">
                Notlar & System Prompt
              </h2>
              <p className="text-xs text-slate-400">
                Aktif notlar ve system prompt her sohbette asistana otomatik iletilir.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-800 hover:text-slate-100"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="flex border-b border-slate-800 bg-slate-950/60 px-5 pt-2">
          <button
            type="button"
            onClick={() => setTab('notes')}
            className={`border-b-2 px-4 py-2 text-xs font-semibold transition ${
              tab === 'notes'
                ? 'border-cyan-400 text-cyan-300'
                : 'border-transparent text-slate-400 hover:text-slate-200'
            }`}
          >
            Notlar & Standartlar ({notes.filter((n) => n.enabled).length}/{notes.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('prompt')}
            className={`border-b-2 px-4 py-2 text-xs font-semibold transition ${
              tab === 'prompt'
                ? 'border-cyan-400 text-cyan-300'
                : 'border-transparent text-slate-400 hover:text-slate-200'
            }`}
          >
            System Prompt
          </button>
        </div>

        {tab === 'prompt' ? (
          <div className="flex flex-1 flex-col gap-3 overflow-y-auto p-5">
            <p className="text-xs text-slate-400">
              Asistanın rolünü, dilini, çalışma alışkanlıklarını ve API Gateway
              önceliklerini buradan özelleştirebilirsiniz.
            </p>
            <textarea
              rows={13}
              value={promptDraft}
              onChange={(e) => setPromptDraft(e.target.value)}
              className="w-full flex-1 rounded-xl border border-slate-800 bg-slate-950 p-3.5 font-mono text-xs leading-relaxed text-slate-100 outline-none focus:border-cyan-500"
            />
            <div className="flex items-center justify-between pt-1">
              <button
                type="button"
                disabled={savingPrompt}
                onClick={async () => {
                  setSavingPrompt(true);
                  try {
                    await onResetSystemPrompt();
                  } finally {
                    setSavingPrompt(false);
                  }
                }}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 px-3 py-1.5 text-xs font-medium text-slate-300 transition hover:bg-slate-800"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Varsayılana Sıfırla
              </button>

              <button
                type="button"
                disabled={savingPrompt}
                onClick={async () => {
                  setSavingPrompt(true);
                  try {
                    await onSaveSystemPrompt(promptDraft);
                  } finally {
                    setSavingPrompt(false);
                  }
                }}
                className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-600 px-4 py-1.5 text-xs font-medium text-white transition hover:bg-cyan-500 disabled:opacity-50"
              >
                <Save className="h-3.5 w-3.5" />
                {savingPrompt ? 'Kaydediliyor...' : 'Kaydet'}
              </button>
            </div>
          </div>
        ) : (
          <div className="grid flex-1 gap-4 overflow-y-auto p-5 md:grid-cols-5">
            <div className="space-y-3 md:col-span-3">
              <div className="flex flex-wrap gap-1.5">
                {CATEGORIES.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => setFilterCat(c.id)}
                    className={`rounded-full px-2.5 py-1 text-[11px] font-medium transition ${
                      filterCat === c.id
                        ? 'bg-cyan-600 text-white'
                        : 'bg-slate-800 text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {c.label}
                  </button>
                ))}
              </div>

              <div className="space-y-2">
                {filteredNotes.length === 0 ? (
                  <p className="rounded-xl border border-dashed border-slate-800 p-6 text-center text-xs text-slate-500">
                    Bu kategoride henüz not yok.
                  </p>
                ) : (
                  filteredNotes.map((note) => (
                    <div
                      key={note.id}
                      className={`rounded-xl border p-3 transition ${
                        note.enabled
                          ? 'border-slate-700 bg-slate-950/80'
                          : 'border-slate-800/70 bg-slate-950/30 opacity-70'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <button
                          type="button"
                          onClick={() => startEdit(note)}
                          className="min-w-0 flex-1 text-left"
                        >
                          <div className="truncate text-xs font-semibold text-slate-100">
                            {note.title}
                          </div>
                          <div className="mt-0.5 text-[10px] font-medium uppercase tracking-wider text-cyan-400">
                            {CATEGORIES.find((c) => c.id === note.category)?.label ?? note.category}
                          </div>
                        </button>

                        <div className="flex shrink-0 items-center gap-2">
                          <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-slate-300">
                            <input
                              type="checkbox"
                              checked={note.enabled}
                              onChange={(e) =>
                                onUpdateNote(note.id, { enabled: e.target.checked })
                              }
                              className="h-3.5 w-3.5 accent-cyan-500"
                            />
                            Aktif
                          </label>
                          <button
                            type="button"
                            onClick={() => onDeleteNote(note.id)}
                            title="Notu sil"
                            className="rounded p-1 text-slate-500 transition hover:bg-rose-500/15 hover:text-rose-400"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                      <p className="mt-2 whitespace-pre-wrap text-xs leading-relaxed text-slate-300">
                        {note.content}
                      </p>
                    </div>
                  ))
                )}
              </div>
            </div>

            <div className="space-y-3 rounded-xl border border-slate-800 bg-slate-950/70 p-4 md:col-span-2">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-semibold text-slate-200">
                  {editingId ? 'Notu Düzenle' : 'Yeni Not Ekle'}
                </h3>
                {editingId && (
                  <button
                    type="button"
                    onClick={resetForm}
                    className="text-[11px] text-cyan-400 hover:underline"
                  >
                    Yeniye geç
                  </button>
                )}
              </div>

              <div>
                <label className="mb-1 block text-[11px] text-slate-400">Başlık</label>
                <input
                  type="text"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="Örn: API Gateway Jira Board Karşılıkları"
                  className="w-full rounded-lg border border-slate-800 bg-slate-900 px-3 py-1.5 text-xs text-slate-100 outline-none focus:border-cyan-500"
                />
              </div>

              <div>
                <label className="mb-1 block text-[11px] text-slate-400">Kategori</label>
                <select
                  value={category}
                  onChange={(e) => setCategory(e.target.value as NoteCategory)}
                  className="w-full rounded-lg border border-slate-800 bg-slate-900 px-3 py-1.5 text-xs text-slate-100 outline-none focus:border-cyan-500"
                >
                  {CATEGORIES.filter((c) => c.id !== 'all').map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.label}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="mb-1 block text-[11px] text-slate-400">İçerik</label>
                <textarea
                  rows={7}
                  value={content}
                  onChange={(e) => setContent(e.target.value)}
                  placeholder="Örn: Clone işlemlerini ~/works/apigw altına al. 'Ödeme Board' -> Jira Project: PAYGW."
                  className="w-full rounded-lg border border-slate-800 bg-slate-900 p-2.5 text-xs leading-relaxed text-slate-100 outline-none focus:border-cyan-500"
                />
              </div>

              <button
                type="button"
                disabled={savingNote || !title.trim() || !content.trim()}
                onClick={handleSaveNote}
                className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-cyan-600 px-3 py-2 text-xs font-medium text-white transition hover:bg-cyan-500 disabled:opacity-40"
              >
                <Plus className="h-3.5 w-3.5" />
                {editingId ? 'Değişiklikleri Kaydet' : 'Notu Ekle & Aktifleştir'}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
