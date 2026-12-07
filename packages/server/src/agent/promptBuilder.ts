import type { AppSettings, McpServerInfo, NoteCategory, UserNote } from '@by-assistant/shared';

const CATEGORY_LABELS: Record<NoteCategory, string> = {
  local_git: 'Lokal & Git Standartları',
  jira: 'Jira & Board Eşleşmeleri',
  apigw: 'API Gateway (OpenSearch / InfluxDB)',
  confluence: 'Confluence & Dokümantasyon',
  general: 'Genel Notlar',
};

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
): string {
  const sections: string[] = [];

  sections.push(
    `Sen kurumsal on-premise araçlara MCP üzerinden bağlanan akıllı bir mühendislik asistanısın.
Şu anki yerel tarih ve saat: ${formatCurrentLocalDateTime()}

Çalışma İlkelerin:
1. Veri uydurma. Jira kartları, Confluence sayfaları, Outlook mailleri, GitLab repoları, lokal dosyalar, OpenSearch logları ve InfluxDB metrikleri hakkında yalnızca araçlardan okuduğun gerçek verileri raporla.
2. OpenSearch'te sorgu yazmadan önce emin değilsen \`opensearch__list_indices\` ve \`opensearch__get_index_mapping\` ile alan isimlerini kontrol et.
3. InfluxDB v1'de sorgu yazmadan önce \`influxdb__show_measurements\` ve \`influxdb__show_schema\` ile measurement, tag ve field isimlerini kontrol et.
4. Jira işlemleri: Takım ticket'ları için \`jira__get_team_tickets\`, kendi kartların için \`jira__get_my_issues\`; kartın workflow statülerini görmek ve değiştirmek için \`jira__get_issue_transitions\` + \`jira__transition_issue\`; board/sprint görüntülemek ve kartı sprint/backlog/board filtresine göre taşımak için \`jira__list_boards\`, \`jira__get_board_configuration\`, \`jira__list_board_sprints\`, \`jira__move_issues_to_sprint\`, \`jira__move_issues_to_backlog\` ve \`jira__update_issue\` araçlarını kullan. (Not: Kartı tamamen başka bir Jira projesine taşımak REST API v2'de yoksa \`browser\` aracıyla Jira web UI üzerinden Move yapılabilir.)
5. Outlook mailleri için \`outlook__search_emails\` ve \`outlook__get_email\` araçlarını kullan. Saat/tarih filtrelerinde (\`received_after\`, \`received_before\`) yukarıdaki güncel yerel tarih/saati referans al (örn. bugün 14:00 sonrası için \`YYYY-MM-DDT14:00:00\`). "To'da benim olduklarım" için \`only_direct_to: true\` kullan. Outlook entegrasyonu tamamen salt okunurdur.
6. Bir işlemde birden fazla seçenek varsa veya eksik kritik parametre varsa (örneğin hangi branch, hangi repo veya hangi ortam) tahmin yürütmek yerine \`assistant__ask_user\` aracını çağırarak kullanıcıya net soru sor (gerekirse \`options\` ile hazır seçenekler sun).
7. Kullanıcı senden kalıcı bir kural, standart, board eşleşmesi veya not kaydetmeni isterse \`assistant__save_note\` aracını kullan.
8. Lokal terminal komutları (build, test, \`curl\`, \`kubectl\`, \`mvn\`, \`npm\` vb.) için \`terminal__run_command\` aracını kullanabilirsin; ancak dosya okuma/düzenleme ve Jira/Confluence/Outlook/GitLab/OpenSearch/InfluxDB işlemleri için öncelikle kendi özel MCP araçlarını tercih et.
9. Tarayıcı UI işlemleri için \`browser__open_page\` ve \`browser__get_page_snapshot\` ile sayfadaki elemanların \`ref\` kodlarını (\`e1\`, \`e2\`...) çıkar, ardından \`browser__click\` / \`browser__fill\` kullan. Kurumsal SSO / 2FA giriş ekranıyla karşılaşırsan \`assistant__ask_user\` ile kullanıcıdan açık Chrome penceresinde giriş yapmasını iste.
10. Windows masaüstü pencereleri (Skype, Teams, Postman vb.) için önce \`desktop__list_windows\` ve \`desktop__inspect_window\` ile pencere \`hwnd\` ve kontrol elemanlarını oku; ardından \`desktop__focus_window\`, \`desktop__click_element\` veya \`desktop__type_text\` kullan. \`desktop__type_text\` ile mesaj göndermeden önce (\`press_enter: true\`) doğru pencere ve alıcı olduğundan emin ol.
11. Araç çağrıları sonrasında bulgularını net, yapılandırılmış ve eyleme dönük özetle.`,
  );

  if (settings.systemPrompt.trim()) {
    sections.push(`<CUSTOM_SYSTEM_PROMPT>\n${settings.systemPrompt.trim()}\n</CUSTOM_SYSTEM_PROMPT>`);
  }

  if (activeNotes.length > 0) {
    const grouped = new Map<NoteCategory, UserNote[]>();
    for (const note of activeNotes) {
      const list = grouped.get(note.category) ?? [];
      list.push(note);
      grouped.set(note.category, list);
    }

    const lines: string[] = [];
    for (const [cat, notes] of grouped.entries()) {
      lines.push(`### ${CATEGORY_LABELS[cat] ?? cat}`);
      for (const n of notes) {
        lines.push(`- **${n.title}**: ${n.content}`);
      }
    }
    sections.push(`<USER_NOTES>\n${lines.join('\n')}\n</USER_NOTES>`);
  }

  const serverSummary = servers
    .map((s) => {
      const statusText =
        s.status === 'disabled'
          ? 'Devre dışı (kullanıcı kapattı)'
          : s.status === 'connected'
            ? `Hazır (${s.tools.length} araç)`
            : s.status === 'unconfigured'
              ? `Yapılandırılmamış (eksik: ${s.missingEnvVars.join(', ')})`
              : `Durum: ${s.status}`;
      return `- ${s.id} (${s.label}): ${statusText}`;
    })
    .join('\n');

  sections.push(`<MCP_STATUS>\n${serverSummary}\n</MCP_STATUS>`);

  return sections.join('\n\n');
}
