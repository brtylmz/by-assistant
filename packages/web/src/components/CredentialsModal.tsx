import type { CredentialGroupInfo, CredentialsOverview } from '@by-assistant/shared';
import {
  AlertTriangle,
  ArrowRightLeft,
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Lock,
  Save,
  Search,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';

interface CredentialsModalProps {
  open: boolean;
  overview: CredentialsOverview | null;
  initialQuery?: string;
  onClose: () => void;
  onSaveCredentials: (entries: Record<string, string>) => Promise<void>;
  onDeleteCredential: (key: string) => Promise<void>;
  onImportFromEnv: (scrubEnvFile: boolean) => Promise<void>;
}

export function CredentialsModal({
  open,
  overview,
  initialQuery = '',
  onClose,
  onSaveCredentials,
  onDeleteCredential,
  onImportFromEnv,
}: CredentialsModalProps) {
  const [searchQuery, setSearchQuery] = useState(initialQuery);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [revealedKeys, setRevealedKeys] = useState<Set<string>>(() => new Set());
  const [savingGroupId, setSavingGroupId] = useState<string | null>(null);
  const [deletingKey, setDeletingKey] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [scrubAfterImport, setScrubAfterImport] = useState(true);

  useEffect(() => {
    if (open) {
      setSearchQuery(initialQuery);
    } else {
      setDrafts({});
      setRevealedKeys(new Set());
    }
  }, [open, initialQuery]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  const filteredGroups = useMemo<CredentialGroupInfo[]>(() => {
    const groups = overview?.groups ?? [];
    const q = searchQuery.trim().toLocaleLowerCase('tr-TR');
    if (!q) return groups;
    return groups.filter(
      (g) =>
        g.id.toLocaleLowerCase('tr-TR').includes(q) ||
        g.label.toLocaleLowerCase('tr-TR').includes(q) ||
        g.description.toLocaleLowerCase('tr-TR').includes(q) ||
        g.fields.some(
          (f) =>
            f.key.toLocaleLowerCase('tr-TR').includes(q) ||
            f.label.toLocaleLowerCase('tr-TR').includes(q) ||
            f.description.toLocaleLowerCase('tr-TR').includes(q),
        ),
    );
  }, [overview?.groups, searchQuery]);

  if (!open) return null;

  const setDraft = (key: string, value: string) => {
    setDrafts((prev) => ({ ...prev, [key]: value }));
  };

  const toggleReveal = (key: string) => {
    setRevealedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const handleSaveGroup = async (group: CredentialGroupInfo) => {
    const entries: Record<string, string> = {};
    for (const field of group.fields) {
      const raw = drafts[field.key] ?? '';
      const val = field.sensitive ? raw : raw.trim();
      if (val.length > 0) {
        entries[field.key] = val;
      }
    }
    const keys = Object.keys(entries);
    if (keys.length === 0) return;

    setSavingGroupId(group.id);
    try {
      await onSaveCredentials(entries);
      setDrafts((prev) => {
        const next = { ...prev };
        for (const k of keys) {
          delete next[k];
        }
        return next;
      });
      setRevealedKeys((prev) => {
        const next = new Set(prev);
        for (const k of keys) next.delete(k);
        return next;
      });
    } finally {
      setSavingGroupId(null);
    }
  };

  const handleDeleteField = async (key: string) => {
    setDeletingKey(key);
    try {
      await onDeleteCredential(key);
    } finally {
      setDeletingKey(null);
    }
  };

  const handleImport = async () => {
    setImporting(true);
    try {
      await onImportFromEnv(scrubAfterImport);
    } finally {
      setImporting(false);
    }
  };

  return (
    <div
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="credentials-modal-title"
        className="flex max-h-[88vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-slate-800 bg-slate-900 shadow-2xl"
      >
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 px-5 py-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-400 ring-1 ring-emerald-500/30">
              <KeyRound className="h-5 w-5" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2
                  id="credentials-modal-title"
                  className="text-base font-semibold text-slate-100"
                >
                  Kimlik Bilgileri &amp; Şifre Kasası
                </h2>
                {overview && (
                  <span
                    className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium ${
                      overview.isNativeOsStore
                        ? 'bg-emerald-500/15 text-emerald-300 ring-1 ring-emerald-500/30'
                        : 'bg-cyan-500/15 text-cyan-300 ring-1 ring-cyan-500/30'
                    }`}
                  >
                    <ShieldCheck className="h-3 w-3" />
                    {overview.backendLabel}
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-400">
                URL ve ortam ayarları <code className="font-mono text-slate-300">.env</code> içinde kalır; kişisel şifre ve tokenlar kasadan otomatik okunur
                {overview ? ` · ${overview.storedCount} kayıtlı bilgi` : ''}.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Kapat"
            className="rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-800 hover:text-slate-100"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {overview && overview.envPlaintextCount > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-amber-500/25 bg-amber-950/30 px-5 py-3 text-xs text-amber-200">
            <div className="space-y-1.5">
              <div className="flex items-center gap-2 font-semibold text-amber-100">
                <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400" />
                <span>
                  .env dosyasında {overview.envPlaintextCount} düz metin kullanıcı/şifre bilgisi tespit edildi.
                </span>
              </div>
              <label className="inline-flex cursor-pointer items-center gap-2 text-[11px] text-amber-200/90">
                <input
                  type="checkbox"
                  checked={scrubAfterImport}
                  onChange={(e) => setScrubAfterImport(e.target.checked)}
                  className="h-3.5 w-3.5 accent-amber-500"
                />
                <span>
                  Aktardıktan sonra şifre/token değerlerini .env dosyasından temizle (URL&apos;ler korunur)
                </span>
              </label>
            </div>
            <button
              type="button"
              disabled={importing}
              onClick={handleImport}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-amber-500 px-3 py-1.5 text-xs font-semibold text-slate-950 transition hover:bg-amber-400 disabled:opacity-50"
            >
              {importing ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <ArrowRightLeft className="h-3.5 w-3.5" />
              )}
              Kasaya Aktar (.env → Kasa)
            </button>
          </div>
        )}

        <div className="flex items-center gap-2 border-b border-slate-800/80 bg-slate-950/60 px-5 py-2.5">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Servis veya anahtar ara (örn: jira, gitlab, şifre, token)..."
              className="w-full rounded-lg border border-slate-800 bg-slate-900 py-1.5 pl-8 pr-7 text-xs text-slate-100 placeholder-slate-500 outline-none focus:border-cyan-500"
            />
            {searchQuery && (
              <button
                type="button"
                aria-label="Aramayı temizle"
                onClick={() => setSearchQuery('')}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-200"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
          <span className="shrink-0 text-[11px] text-slate-500">
            {filteredGroups.length} servis
          </span>
        </div>

        <div className="grid flex-1 gap-3 overflow-y-auto p-5 md:grid-cols-2">
          {!overview ? (
            <div className="col-span-full flex items-center justify-center gap-2 py-12 text-xs text-slate-400">
              <Loader2 className="h-4 w-4 animate-spin text-emerald-400" />
              Kasa bilgileri yükleniyor...
            </div>
          ) : filteredGroups.length === 0 ? (
            <div className="col-span-full rounded-xl border border-dashed border-slate-800 px-4 py-10 text-center text-xs text-slate-500">
              &ldquo;{searchQuery}&rdquo; ile eşleşen servis veya kimlik bilgisi bulunamadı.
            </div>
          ) : (
            filteredGroups.map((group) => {
              const hasDraft = group.fields.some((f) => {
                const raw = drafts[f.key] ?? '';
                return (f.sensitive ? raw : raw.trim()).length > 0;
              });
              const isSaving = savingGroupId === group.id;

              return (
                <section
                  key={group.id}
                  className="flex flex-col rounded-xl border border-slate-800 bg-slate-950/70 p-4"
                >
                  <div className="mb-3 flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <h3 className="text-sm font-semibold text-slate-100">{group.label}</h3>
                      <p className="mt-0.5 text-[11px] text-slate-400">{group.description}</p>
                      {group.urlEnvHint && (
                        <div className="mt-1.5 inline-flex max-w-full items-center gap-1 rounded-md border border-slate-800 bg-slate-900/90 px-2 py-0.5 text-[10px] text-slate-300">
                          <Lock className="h-2.5 w-2.5 shrink-0 text-slate-500" />
                          <span className="truncate font-mono">
                            {group.configuredUrl || `${group.urlEnvHint} (.env'de tanımlı değil)`}
                          </span>
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="flex-1 space-y-2.5">
                    {group.fields.map((field) => {
                      const draftValue = drafts[field.key] ?? '';
                      const isRevealed = revealedKeys.has(field.key);
                      const isDeleting = deletingKey === field.key;

                      return (
                        <div key={field.key} className="space-y-1">
                          <div className="flex flex-wrap items-center justify-between gap-1.5">
                            <div className="flex min-w-0 items-center gap-1.5">
                              <label
                                htmlFor={`cred-${field.key}`}
                                className="truncate text-[11px] font-medium text-slate-200"
                              >
                                {field.label}
                              </label>
                              <code className="rounded bg-slate-900 px-1 py-0.5 font-mono text-[9px] text-slate-500">
                                {field.key}
                              </code>
                            </div>

                            <div className="flex shrink-0 items-center gap-1">
                              {field.source === 'credential_store' ? (
                                <span className="inline-flex items-center gap-0.5 rounded-full bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium text-emerald-300">
                                  <CheckCircle2 className="h-2.5 w-2.5" />
                                  Kasada Kayıtlı
                                </span>
                              ) : field.source === 'env' ? (
                                <span className="inline-flex items-center gap-0.5 rounded-full bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-300">
                                  <AlertTriangle className="h-2.5 w-2.5" />
                                  .env&apos;de Düz Metin
                                </span>
                              ) : (
                                <span className="rounded-full bg-slate-800 px-1.5 py-0.5 text-[10px] font-medium text-slate-500">
                                  Boş
                                </span>
                              )}
                              {field.inCredentialStore && (
                                <button
                                  type="button"
                                  disabled={isDeleting || isSaving}
                                  onClick={() => handleDeleteField(field.key)}
                                  title={`${field.label} bilgisini kasadan sil`}
                                  aria-label={`${field.key} bilgisini kasadan sil`}
                                  className="rounded p-0.5 text-slate-500 transition hover:bg-rose-500/15 hover:text-rose-400 disabled:opacity-40"
                                >
                                  {isDeleting ? (
                                    <Loader2 className="h-3 w-3 animate-spin" />
                                  ) : (
                                    <Trash2 className="h-3 w-3" />
                                  )}
                                </button>
                              )}
                            </div>
                          </div>

                          <div className="relative">
                            <input
                              id={`cred-${field.key}`}
                              type={field.sensitive && !isRevealed ? 'password' : 'text'}
                              autoComplete="new-password"
                              value={draftValue}
                              onChange={(e) => setDraft(field.key, e.target.value)}
                              placeholder={
                                field.sensitive
                                  ? field.hasValue
                                    ? 'Yeni şifre / token girerek güncelle'
                                    : field.description
                                  : field.displayValue
                                    ? `Mevcut: ${field.displayValue}`
                                    : field.description
                              }
                              className={`w-full rounded-lg border border-slate-800 bg-slate-900 py-1.5 pl-2.5 text-xs text-slate-100 placeholder-slate-500 outline-none transition focus:border-emerald-500/70 ${
                                field.sensitive ? 'pr-8 font-mono' : 'pr-2.5'
                              }`}
                            />
                            {field.sensitive && (
                              <button
                                type="button"
                                onClick={() => toggleReveal(field.key)}
                                aria-label={isRevealed ? 'Gizle' : 'Göster'}
                                title={isRevealed ? 'Gizle' : 'Göster'}
                                className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-500 transition hover:text-slate-200"
                              >
                                {isRevealed ? (
                                  <EyeOff className="h-3.5 w-3.5" />
                                ) : (
                                  <Eye className="h-3.5 w-3.5" />
                                )}
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  <div className="mt-3 flex items-center justify-end border-t border-slate-800/80 pt-2.5">
                    <button
                      type="button"
                      disabled={!hasDraft || isSaving}
                      onClick={() => handleSaveGroup(group)}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white transition hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      {isSaving ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Save className="h-3.5 w-3.5" />
                      )}
                      Kaydet / Güncelle
                    </button>
                  </div>
                </section>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
