import type { AppSettings, McpServerInfo, NoteCategory, UserNote } from '@by-assistant/shared';

const CATEGORY_LABELS: Record<NoteCategory, string> = {
  local_git: 'Lokal & Git Standartları',
  jira: 'Jira & Board Eşleşmeleri',
  apigw: 'API Gateway (OpenSearch / InfluxDB)',
  confluence: 'Confluence & Dokümantasyon',
  outlook: 'Outlook & İletişim',
  services: 'Servisler, Ortamlar & URLler',
  general: 'Genel Notlar',
};

const CATEGORY_KEYWORDS: Array<{ category: NoteCategory; pattern: RegExp }> = [
  {
    category: 'jira',
    pattern: /\b(jira|ticket|kart|board|sprint|backlog|workflow|jql|issue|stat[üu]|assignee|proje)\b/i,
  },
  {
    category: 'local_git',
    pattern: /\b(git|gitlab|clone|repo|branch|lokal|local|dizin|klas[öo]r|commit|push|pull|terminal|komut)\b/i,
  },
  {
    category: 'apigw',
    pattern: /\b(apigw|api\s*gateway|gateway|opensearch|influx|influxdb|log|metrik|metric|5xx|502|504|4xx|latency|route|upstream|kong|nginx|envoy)\b/i,
  },
  {
    category: 'confluence',
    pattern: /\b(confluence|dok[üu]man|wiki|sayfa|space|runbook|cql)\b/i,
  },
  {
    category: 'outlook',
    pattern: /\b(outlook|mail|e-?posta|skype|teams|mesaj|iletisim|toplant[ıi])\b/i,
  },
  {
    category: 'services',
    pattern: /\b(servis|service|ortam|env|prod|preprod|uat|test|dev|staging|url|endpoint|port|db|veritaban[ıi]|cluster|k8s|kubernetes|pod|concourse|pipeline|deploy|deployment|release|versiyon|version|build|ci\/?cd|fly)\b/i,
  },
];

export function detectRelevantCategories(text: string): Set<NoteCategory> {
  const found = new Set<NoteCategory>();
  if (!text.trim()) return found;
  for (const rule of CATEGORY_KEYWORDS) {
    if (rule.pattern.test(text)) {
      found.add(rule.category);
    }
  }
  return found;
}

const STOP_WORDS = new Set([
  'bir', 'veya', 'icin', 'ile', 'olan', 'olarak', 'gibi', 'daha', 'cok', 'her',
  'ama', 'fakat', 'ancak', 'son', 'yeni', 'nasil', 'neden', 'nedir', 'bunu', 'sunu',
  'bana', 'ben', 'sen', 'biz', 'siz', 'var', 'yok', 'uzerinde', 'hakkinda', 'kadar',
  'sonra', 'once', 'simdi', 'bugun', 'lutfen', 'getir', 'bak', 'yap', 'ver',
  'the', 'and', 'for', 'with', 'from', 'that', 'this', 'are', 'was', 'were',
  'not', 'all', 'can', 'has', 'have', 'will', 'you', 'your', 'our',
]);

const MAX_FULL_NOTES_COUNT = 10;
const MAX_FULL_NOTES_CHARS = 9_000;
const MAX_SINGLE_NOTE_CHARS = 2_400;
const MAX_INDEX_NOTES_LINES = 40;

function normalizePromptText(s: string): string {
  return s.toLocaleLowerCase('tr-TR').replace(/ı/g, 'i').replace(/i\u0307/g, 'i');
}

function truncateNoteBody(content: string): string {
  if (content.length <= MAX_SINGLE_NOTE_CHARS) return content;
  return `${content.slice(0, MAX_SINGLE_NOTE_CHARS)}\n... [kısaltıldı; tamamı için assistant__search_notes]`;
}

export function selectNotesForContext(
  activeNotes: UserNote[],
  recentText: string,
): { fullNotes: UserNote[]; indexOnlyNotes: UserNote[] } {
  const totalChars = activeNotes.reduce((sum, n) => sum + n.title.length + n.content.length, 0);
  if (activeNotes.length <= 10 && totalChars <= 6_000) {
    return { fullNotes: activeNotes, indexOnlyNotes: [] };
  }

  const relevantCats = detectRelevantCategories(recentText);
  const queryTokens = Array.from(
    new Set(
      normalizePromptText(recentText)
        .split(/[^a-z0-9çğöşü]+/i)
        .filter((t) => t.length >= 3 && !STOP_WORDS.has(t)),
    ),
  );

  const pinnedNotes: UserNote[] = [];
  const qualifying: Array<{ note: UserNote; score: number }> = [];
  const indexOnlyNotes: UserNote[] = [];

  for (const note of activeNotes) {
    if (note.pinned) {
      pinnedNotes.push(note);
      continue;
    }

    let score = 0;
    if (relevantCats.has(note.category)) {
      score += 4;
    }

    if (queryTokens.length > 0) {
      const titleLow = normalizePromptText(note.title);
      const tagsLow = normalizePromptText((note.tags ?? []).join(' '));
      const contentLow = normalizePromptText(note.content);
      let contentBonus = 0;
      for (const tok of queryTokens) {
        if (titleLow.includes(tok)) score += 4;
        if (tagsLow.includes(tok)) score += 4;
        if (contentBonus < 3 && contentLow.includes(tok)) {
          contentBonus += 1;
        }
      }
      score += contentBonus;
    }

    if (score >= 2) {
      qualifying.push({ note, score });
    } else {
      indexOnlyNotes.push(note);
    }
  }

  qualifying.sort(
    (a, b) => b.score - a.score || b.note.updatedAt.localeCompare(a.note.updatedAt),
  );

  const fullNotes: UserNote[] = [...pinnedNotes];
  let usedChars = pinnedNotes.reduce((sum, n) => sum + n.title.length + n.content.length, 0);
  let nonPinnedCount = 0;

  for (const { note } of qualifying) {
    const effectiveLen = note.title.length + Math.min(note.content.length, MAX_SINGLE_NOTE_CHARS);
    if (
      nonPinnedCount >= MAX_FULL_NOTES_COUNT ||
      usedChars + effectiveLen > MAX_FULL_NOTES_CHARS
    ) {
      indexOnlyNotes.push(note);
      continue;
    }
    fullNotes.push(note);
    nonPinnedCount += 1;
    usedChars += effectiveLen;
  }

  indexOnlyNotes.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

  return { fullNotes, indexOnlyNotes };
}

function formatCurrentLocalDateTime(now: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const offsetMin = -now.getTimezoneOffset();
  const sign = offsetMin >= 0 ? '+' : '-';
  const absMin = Math.abs(offsetMin);
  const tz = `UTC${sign}${pad(Math.floor(absMin / 60))}:${pad(absMin % 60)}`;
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())} (${tz})`;
}

export function buildSystemPrompt(
  settings: AppSettings,
  activeNotes: UserNote[],
  servers: McpServerInfo[],
  recentConversationText = '',
): string {
  const sections: string[] = [];

  const autoLearnSection =
    settings.autoLearn !== false
      ? `
Kendi Kendini Geliştiren Kalıcı Hafıza (Otomatik Not Alma):
- Kullanıcı sohbet sırasında gelecekte tekrar işe yarayacak kalıcı bir bilgi paylaştığında (örn: servis/repo eşleşmesi, Jira board kuralı, OpenSearch/InfluxDB alan adı, ortam URL'i, lokal çalışma standardı, ekip kişisi, tercih veya düzeltme) senden açıkça "not al" demesini BEKLEMEDEN proaktif olarak \`assistant__save_note\` aracını çağır.
- Notu kullanıcının da arayüzden rahatça okuyup düzenleyebileceği temiz Markdown formatında yaz (\`- **Anahtar**: Değer\` maddeleriyle), uygun kategoriyi (\`local_git\`, \`jira\`, \`apigw\`, \`confluence\`, \`outlook\`, \`services\`, \`general\`) ve açıklayıcı etiketleri (\`tags\`) seç.
- Mevcut bir notun konusuyla ilgili ek bilgi gelirse yeni kopya açmak yerine mevcut notun \`note_id\`'si (veya aynı \`title\` + \`category\`) üzerinden \`mode: "append"\` veya \`"replace"\` ile güncelle.
- Geçici/tek seferlik soruları veya anlık selamlaşmaları ASLA not alma. Bir bilgiyi kaydettiğinde yanıtının sonunda kısaca hangi kategoriye not aldığını belirt.`
      : '';

  sections.push(
    `Sen kurumsal on-premise araçlara MCP üzerinden bağlanan akıllı bir mühendislik asistanısın.
Şu anki yerel tarih ve saat: ${formatCurrentLocalDateTime()}

Çalışma İlkelerin:
1. Veri uydurma. Jira kartları, Confluence sayfaları, Outlook mailleri, GitLab repoları, lokal dosyalar, OpenSearch logları ve InfluxDB metrikleri hakkında yalnızca araçlardan okuduğun gerçek verileri raporla.
2. OpenSearch'te birden fazla ortam/cluster tanımlı olabilir; emin değilsen önce \`opensearch__list_clusters\` ile ortamları kontrol et ve ilgili araca \`cluster\` parametresini geçir. Sorgu yazmadan önce \`opensearch__list_indices\` ve \`opensearch__get_index_mapping\` ile alan isimlerini doğrula.
3. InfluxDB v1 ve Concourse'ta da birden fazla ortam/instance tanımlı olabilir; gerektiğinde \`influxdb__list_instances\` / \`concourse__list_instances\` ile tanımlı ortamları görüp \`instance\` parametresiyle hedef seç. InfluxDB'de sorgu yazmadan önce \`influxdb__show_measurements\` ve \`influxdb__show_schema\` ile measurement, tag ve field isimlerini kontrol et.
4. Jira işlemleri: Takım ticket'ları için \`jira__get_team_tickets\`, kendi kartların için \`jira__get_my_issues\`; kartın workflow statülerini görmek ve değiştirmek için \`jira__get_issue_transitions\` + \`jira__transition_issue\`; board/sprint görüntülemek ve kartı sprint/backlog/board filtresine göre taşımak için \`jira__list_boards\`, \`jira__get_board_configuration\`, \`jira__list_board_sprints\`, \`jira__move_issues_to_sprint\`, \`jira__move_issues_to_backlog\` ve \`jira__update_issue\` araçlarını kullan. (Not: Kartı tamamen başka bir Jira projesine taşımak REST API v2'de yoksa \`browser\` aracıyla Jira web UI üzerinden Move yapılabilir.)
5. Outlook mailleri için \`outlook__search_emails\` ve \`outlook__get_email\` araçlarını kullan. Saat/tarih filtrelerinde (\`received_after\`, \`received_before\`) yukarıdaki güncel yerel tarih/saati referans al (örn. bugün 14:00 sonrası için \`YYYY-MM-DDT14:00:00\`). "To'da benim olduklarım" için \`only_direct_to: true\` kullan. Outlook entegrasyonu tamamen salt okunurdur.
6. Bir işlemde birden fazla seçenek varsa veya eksik kritik parametre varsa (örneğin hangi branch, hangi repo veya hangi ortam) tahmin yürütmek yerine \`assistant__ask_user\` aracını çağırarak kullanıcıya net soru sor (gerekirse \`options\` ile hazır seçenekler sun).
7. Kalıcı notları okumak/aramak için \`assistant__search_notes\`, kaydetmek/güncellemek için \`assistant__save_note\`, eskimiş bir notu kaldırmak için \`assistant__delete_note\` kullan.
8. Lokal terminal komutları (build, test, \`curl\`, \`kubectl\`, \`mvn\`, \`npm\` vb.) için \`terminal__run_command\` aracını kullanabilirsin; ancak dosya okuma/düzenleme ve Jira/Confluence/Outlook/GitLab/OpenSearch/InfluxDB işlemleri için öncelikle kendi özel MCP araçlarını tercih et.
9. Tarayıcı UI işlemleri için \`browser__open_page\` varsayılan olarak sayfadaki etkileşimli elemanların \`ref\` kodlarını (\`e1\`, \`e2\`...) tek çağrıda döner; ek arama için \`browser__get_page_snapshot\` (\`filter_text\`, \`viewport_only\`), dinamik SPA beklemeleri için \`browser__wait_for\`, kaydırma için \`browser__scroll\`, çok adımlı form/tıklama akışları için \`browser__batch_actions\` kullan. Kurumsal SSO / 2FA giriş ekranıyla karşılaşırsan \`assistant__ask_user\` ile kullanıcıdan açık Chrome penceresinde giriş yapmasını iste.
10. Windows masaüstü pencereleri için önce \`desktop__list_windows\` / \`desktop__launch_app\` (\`wait_for_title\` veya \`wait_for_process\`) / \`desktop__wait_for_window\` ve \`desktop__inspect_window\` (\`filter_text\` ile) kullan; ardından \`desktop__focus_window\`, \`desktop__click_element\`, \`desktop__type_text\` (\`clear_first\`, \`x/y\`, \`press_enter\`), \`desktop__send_keys\` (\`Ctrl+S\`, \`Ctrl+Shift+P\`, \`Enter\`...), \`desktop__scroll\` veya çok adımlı akışlar için \`desktop__batch_actions\` kullan. **Önemli:** Lokal repo/kod geliştirme ve dosya düzenleme için masaüstü GUI üzerinden yazmak yerine \`filesystem\` + \`terminal\` MCP araçlarını tercih et; \`desktop\` MCP'yi yalnızca GUI gerektiren uygulamalarda (Skype, Postman, SoapUI vb.) kullan. \`desktop__type_text\` ile mesaj göndermeden önce (\`press_enter: true\`) doğru pencere ve alıcı olduğundan emin ol.
11. Araç çağrıları sonrasında bulgularını net, yapılandırılmış ve eyleme dönük özetle.${autoLearnSection ? `\n${autoLearnSection}` : ''}`,
  );

  if (settings.systemPrompt.trim()) {
    sections.push(`<CUSTOM_SYSTEM_PROMPT>\n${settings.systemPrompt.trim()}\n</CUSTOM_SYSTEM_PROMPT>`);
  }

  if (activeNotes.length > 0) {
    const { fullNotes, indexOnlyNotes } = selectNotesForContext(
      activeNotes,
      recentConversationText,
    );

    if (fullNotes.length > 0) {
      const grouped = new Map<NoteCategory, UserNote[]>();
      for (const note of fullNotes) {
        const list = grouped.get(note.category) ?? [];
        list.push(note);
        grouped.set(note.category, list);
      }

      const lines: string[] = [];
      for (const [cat, notes] of grouped.entries()) {
        lines.push(`### ${CATEGORY_LABELS[cat] ?? cat} (${cat})`);
        for (const n of notes) {
          const tagsSuffix =
            n.tags && n.tags.length > 0 ? ` [etiketler: ${n.tags.join(', ')}]` : '';
          const body = n.pinned ? n.content : truncateNoteBody(n.content);
          lines.push(`- **${n.title}** (id: \`${n.id}\`)${tagsSuffix}:\n${body}`);
        }
      }
      sections.push(`<USER_NOTES>\n${lines.join('\n')}\n</USER_NOTES>`);
    }

    if (indexOnlyNotes.length > 0) {
      const shownIndex = indexOnlyNotes.slice(0, MAX_INDEX_NOTES_LINES);
      const remaining = indexOnlyNotes.length - shownIndex.length;
      const idxLines = shownIndex.map((n) => {
        const tags = n.tags && n.tags.length > 0 ? ` [${n.tags.join(', ')}]` : '';
        return `- [${n.category}] ${n.title}${tags} (id: ${n.id})`;
      });
      if (remaining > 0) {
        idxLines.push(
          `- ... ve ${remaining} aktif not daha (\`assistant__search_notes\` ile arayabilirsin)`,
        );
      }
      sections.push(
        `<OTHER_AVAILABLE_NOTES>\nDetayına ihtiyaç duyarsan \`assistant__search_notes\` ile okuyabilirsin:\n${idxLines.join('\n')}\n</OTHER_AVAILABLE_NOTES>`,
      );
    }
  }

  const serverSummary = servers
    .map((s) => {
      const enabledTools = s.tools.filter((t) => t.enabled);
      const disabledTools = s.tools.filter((t) => !t.enabled);
      const connectedText =
        s.tools.length > 0 && enabledTools.length === 0
          ? 'Tüm araçları devre dışı (kullanıcı kapattı)'
          : disabledTools.length > 0
            ? `Hazır (${enabledTools.length}/${s.tools.length} araç aktif; kapalı: ${disabledTools.map((t) => t.name).join(', ')})`
            : `Hazır (${s.tools.length} araç)`;
      const statusText =
        s.status === 'disabled'
          ? 'Devre dışı (kullanıcı kapattı)'
          : !s.availableForActiveProvider
            ? `Aktif model sağlayıcısı için kapalı (${s.disabledReason ?? 'erişim kısıtlı'})`
            : s.status === 'connected'
              ? connectedText
              : s.status === 'unconfigured'
                ? `Yapılandırılmamış (eksik: ${s.missingEnvVars.join(', ')})`
                : `Durum: ${s.status}`;
      return `- ${s.id} (${s.label}): ${statusText}`;
    })
    .join('\n');

  sections.push(`<MCP_STATUS>\n${serverSummary}\n</MCP_STATUS>`);

  if (
    settings.agentMode === 'orchestrator' &&
    !settings.activeModel.toLowerCase().startsWith('copilot:')
  ) {
    const subModel = settings.subagentModel?.trim() || settings.activeModel;
    sections.push(`<ORCHESTRATOR_MODE>
Aktif çalışma modu: Orkestratör (Üst Model: \`${settings.activeModel}\`, Alt Model: \`${subModel}\`).
- Tek adımlı ve basit sorgularda araçları doğrudan kendin çağırabilirsin (gereksiz devretme yapma).
- Birden fazla servis/dosya/log kaynağını kapsamlı ve çok adımlı araştırmak gerektiğinde \`assistant__delegate_task\` aracını aynı turda **paralel** çağırarak bağımsız salt okunur alt görevleri alt modele devret.
- Her \`assistant__delegate_task\` çağrısına net bir \`role\`, açık bir \`task\` ve mümkünse daraltılmış \`servers\` listesi ver (alt ajanlar yalnızca okuma araçlarına sahiptir).
- Alt ajanlardan dönen özet bulguları sentezle; yazma/değiştirme işlemlerini ve kullanıcıyla doğrudan iletişimi her zaman kendin yürüt.
</ORCHESTRATOR_MODE>`);
  }

  return sections.join('\n\n');
}
