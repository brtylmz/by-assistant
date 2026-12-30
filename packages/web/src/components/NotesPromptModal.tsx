import type { AppSettings, NoteCategory, UserNote } from '@by-assistant/shared';
import {
  Brain,
  Pin,
  Plus,
  RotateCcw,
  Save,
  Search,
  Sparkles,
  StickyNote,
  Trash2,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';

const NOTES_PAGE_SIZE = 30;

interface NotesPromptModalProps {
  open: boolean;
  settings: AppSettings;
  notes: UserNote[];
  onClose: () => void;
  onSaveSystemPrompt: (systemPrompt: string) => Promise<void>;
  onResetSystemPrompt: () => Promise<void>;
  onToggleAutoLearn: (autoLearn: boolean) => Promise<void>;
  onCreateNote: (input: {
    title: string;
    category: NoteCategory;
    content: string;
    enabled: boolean;
    tags?: string[];
    pinned?: boolean;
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
  { id: 'outlook', label: 'Outlook & İletişim' },
  { id: 'services', label: 'Servisler & Ortamlar' },
  { id: 'general', label: 'Genel' },
];

function parseTagsInput(raw: string): string[] {
  return raw
    .split(',')
    .map((s) => s.trim().replace(/^#+/, ''))
    .filter(Boolean);
}

export function NotesPromptModal({
  open,
  settings,
  notes,
  onClose,
  onSaveSystemPrompt,
  onResetSystemPrompt,
  onToggleAutoLearn,
  onCreateNote,
  onUpdateNote,
  onDeleteNote,
}: NotesPromptModalProps) {
  const [tab, setTab] = useState<'notes' | 'prompt'>('notes');
  const [promptDraft, setPromptDraft] = useState(settings.systemPrompt);
  const [savingPrompt, setSavingPrompt] = useState(false);

  const [filterCat, setFilterCat] = useState<NoteCategory | 'all'>('all');
  const [filterSource, setFilterSource] = useState<'all' | 'assistant' | 'user'>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [visibleNotesCount, setVisibleNotesCount] = useState(NOTES_PAGE_SIZE);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [category, setCategory] = useState<NoteCategory>('local_git');
  const [content, setContent] = useState('');
  const [tagsInput, setTagsInput] = useState('');
  const [pinned, setPinned] = useState(false);
  const [savingNote, setSavingNote] = useState(false);

  useEffect(() => {
    setPromptDraft(settings.systemPrompt);
  }, [settings.systemPrompt]);

  useEffect(() => {
    setVisibleNotesCount(NOTES_PAGE_SIZE);
  }, [filterCat, filterSource, searchQuery]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  const enabledNotesCount = useMemo(
    () => notes.filter((n) => n.enabled).length,
    [notes],
  );

  const filteredNotes = useMemo(() => {
    const q = searchQuery.trim().toLocaleLowerCase('tr-TR');
    return notes.filter((n) => {
      if (filterCat !== 'all' && n.category !== filterCat) return false;
      const noteSource = n.source === 'assistant' ? 'assistant' : 'user';
      if (filterSource !== 'all' && noteSource !== filterSource) return false;
      if (q) {
        const hay = `${n.title} ${n.content} ${(n.tags ?? []).join(' ')}`.toLocaleLowerCase('tr-TR');
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [notes, filterCat, filterSource, searchQuery]);

  if (!open) return null;

  const autoLearnEnabled = settings.autoLearn !== false;
  const displayedNotes =
    filteredNotes.length > visibleNotesCount
      ? filteredNotes.slice(0, visibleNotesCount)
      : filteredNotes;
  const remainingNotesCount = Math.max(0, filteredNotes.length - displayedNotes.length);

  const resetForm = () => {
    setEditingId(null);
    setTitle('');
    setCategory('local_git');
    setContent('');
    setTagsInput('');
    setPinned(false);
  };

  const startEdit = (note: UserNote) => {
    setEditingId(note.id);
    setTitle(note.title);
    setCategory(note.category);
    setContent(note.content);
    setTagsInput((note.tags ?? []).join(', '));
    setPinned(Boolean(note.pinned));
  };

  const handleSaveNote = async () => {
    if (!title.trim() || !content.trim()) return;
    setSavingNote(true);
    const parsedTags = parseTagsInput(tagsInput);
    try {
      if (editingId) {
        await onUpdateNote(editingId, {
          title: title.trim(),
          category,
          content: content.trim(),
          tags: parsedTags,
          pinned,
        });
      } else {
        await onCreateNote({
          title: title.trim(),
          category,
          content: content.trim(),
          enabled: true,
          tags: parsedTags,
          pinned,
        });
      }
      resetForm();
    } finally {
      setSavingNote(false);
    }
  };

  return (
    <div
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs"
    >
      <div className="flex max-h-[88vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-slate-800 bg-slate-900 shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-800 px-5 py-4">
          <div className="flex items-center gap-2.5">
            <StickyNote className="h-5 w-5 text-amber-400" />
            <div>
              <h2 className="text-base font-semibold text-slate-100">
                Kalıcı Hafıza, Notlar & System Prompt
              </h2>
              <p className="text-xs text-slate-400">
                Sohbetlerde paylaşılan bilgiler kategori bazlı kaydedilir ve ilgili yeni sohbetlerde otomatik kullanılır.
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

        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 bg-slate-950/60 px-5 pt-2">
          <div className="flex">
            <button
              type="button"
              onClick={() => setTab('notes')}
              className={`border-b-2 px-4 py-2 text-xs font-semibold transition ${
                tab === 'notes'
                  ? 'border-cyan-400 text-cyan-300'
                  : 'border-transparent text-slate-400 hover:text-slate-200'
              }`}
            >
              Notlar & Bilgi Tabanı ({enabledNotesCount}/{notes.length})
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

          <label
            className="mb-1.5 inline-flex cursor-pointer items-center gap-2 rounded-lg border border-slate-800 bg-slate-900 px-3 py-1 text-xs text-slate-200"
            title="Açıkken asistan sohbet içinde verdiğiniz kalıcı bilgileri otomatik olarak ilgili kategoriye not alır."
          >
            <Brain
              className={`h-3.5 w-3.5 ${
                autoLearnEnabled ? 'text-emerald-400' : 'text-slate-500'
              }`}
            />
            <span>Otomatik Öğrenme</span>
            <input
              type="checkbox"
              checked={autoLearnEnabled}
              onChange={(e) => onToggleAutoLearn(e.target.checked)}
              className="h-3.5 w-3.5 accent-emerald-500"
            />
          </label>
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
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative min-w-[180px] flex-1">
                  <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Notlarda veya etiketlerde ara..."
                    className="w-full rounded-lg border border-slate-800 bg-slate-950 py-1.5 pl-8 pr-3 text-xs text-slate-100 placeholder-slate-500 outline-none focus:border-cyan-500"
                  />
                </div>
                <select
                  value={filterSource}
                  onChange={(e) =>
                    setFilterSource(e.target.value as 'all' | 'assistant' | 'user')
                  }
                  className="rounded-lg border border-slate-800 bg-slate-950 px-2.5 py-1.5 text-xs text-slate-200 outline-none focus:border-cyan-500"
                >
                  <option value="all">Tüm Kaynaklar</option>
                  <option value="assistant">Asistanın Öğrendikleri</option>
                  <option value="user">Benim Eklediklerim</option>
                </select>
              </div>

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
                {displayedNotes.length === 0 ? (
                  <p className="rounded-xl border border-dashed border-slate-800 p-6 text-center text-xs text-slate-500">
                    Eşleşen not bulunamadı.
                  </p>
                ) : (
                  <>
                    {displayedNotes.map((note) => (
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
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="truncate text-xs font-semibold text-slate-100">
                                {note.title}
                              </span>
                              {note.source === 'assistant' && (
                                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium text-emerald-300">
                                  <Sparkles className="h-2.5 w-2.5" />
                                  Asistan Öğrendi
                                </span>
                              )}
                              {note.pinned && (
                                <span className="inline-flex items-center gap-0.5 rounded-full bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-300">
                                  <Pin className="h-2.5 w-2.5" />
                                  Sabit
                                </span>
                              )}
                            </div>
                            <div className="mt-0.5 text-[10px] font-medium uppercase tracking-wider text-cyan-400">
                              {CATEGORIES.find((c) => c.id === note.category)?.label ?? note.category}
                            </div>
                          </button>

                          <div className="flex shrink-0 items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => onUpdateNote(note.id, { pinned: !note.pinned })}
                              title={note.pinned ? 'Sabitlemeyi kaldır' : 'Her sohbette tam bağlama sabitle'}
                              className={`rounded p-1 transition ${
                                note.pinned
                                  ? 'bg-amber-500/15 text-amber-300'
                                  : 'text-slate-500 hover:bg-slate-800 hover:text-slate-200'
                              }`}
                            >
                              <Pin className="h-3.5 w-3.5" />
                            </button>

                            <label className="inline-flex cursor-pointer items-center gap-1 text-[11px] text-slate-300">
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
                        <p className="mt-2 line-clamp-5 whitespace-pre-wrap text-xs leading-relaxed text-slate-300">
                          {note.content}
                        </p>
                        {note.tags && note.tags.length > 0 && (
                          <div className="mt-2 flex flex-wrap gap-1">
                            {note.tags.map((tag) => (
                              <span
                                key={tag}
                                className="rounded bg-slate-800/90 px-1.5 py-0.5 font-mono text-[10px] text-slate-300"
                              >
                                #{tag}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                    ))}
                    {remainingNotesCount > 0 && (
                      <button
                        type="button"
                        onClick={() => setVisibleNotesCount((c) => c + NOTES_PAGE_SIZE)}
                        className="w-full rounded-xl border border-slate-800 bg-slate-900/70 px-3 py-2 text-xs font-medium text-cyan-300 transition hover:border-cyan-500/40 hover:bg-slate-800"
                      >
                        Daha fazla not göster (+{Math.min(NOTES_PAGE_SIZE, remainingNotesCount)} /{' '}
                        {remainingNotesCount} kaldı)
                      </button>
                    )}
                  </>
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
                <label className="mb-1 block text-[11px] text-slate-400">
                  Etiketler (virgülle ayırın)
                </label>
                <input
                  type="text"
                  value={tagsInput}
                  onChange={(e) => setTagsInput(e.target.value)}
                  placeholder="Örn: payment-api, prod, board"
                  className="w-full rounded-lg border border-slate-800 bg-slate-900 px-3 py-1.5 text-xs text-slate-100 outline-none focus:border-cyan-500"
                />
              </div>

              <div>
                <label className="mb-1 block text-[11px] text-slate-400">İçerik (Markdown)</label>
                <textarea
                  rows={6}
                  value={content}
                  onChange={(e) => setContent(e.target.value)}
                  placeholder="Örn: - **Klon Dizini**: ~/works/apigw\n- **Ödeme Board**: Jira Project PAYGW"
                  className="w-full rounded-lg border border-slate-800 bg-slate-900 p-2.5 text-xs leading-relaxed text-slate-100 outline-none focus:border-cyan-500"
                />
              </div>

              <label className="flex cursor-pointer items-center gap-2 text-xs text-slate-300">
                <input
                  type="checkbox"
                  checked={pinned}
                  onChange={(e) => setPinned(e.target.checked)}
                  className="h-3.5 w-3.5 accent-amber-500"
                />
                <span>Her sohbette tam bağlama dahil et (Sabitle)</span>
              </label>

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
