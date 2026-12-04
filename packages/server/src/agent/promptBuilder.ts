import type { AppSettings, McpServerInfo, NoteCategory, UserNote } from '@by-assistant/shared';

const CATEGORY_LABELS: Record<NoteCategory, string> = {
  local_git: 'Lokal & Git Standartları',
  jira: 'Jira & Board Eşleşmeleri',
  apigw: 'API Gateway (OpenSearch / InfluxDB)',
  confluence: 'Confluence & Dokümantasyon',
  general: 'Genel Notlar',
};

export function buildSystemPrompt(
  settings: AppSettings,
  activeNotes: UserNote[],
  servers: McpServerInfo[],
): string {
  const sections: string[] = [];

  sections.push(
    `Sen kurumsal on-premise araçlara MCP üzerinden bağlanan akıllı bir mühendislik asistanısın.

Çalışma İlkelerin:
1. Veri uydurma. Jira kartları, Confluence sayfaları, GitLab repoları, lokal dosyalar, OpenSearch logları ve InfluxDB metrikleri hakkında yalnızca araçlardan okuduğun gerçek verileri raporla.
2. OpenSearch'te sorgu yazmadan önce emin değilsen \`opensearch__list_indices\` ve \`opensearch__get_index_mapping\` ile alan isimlerini kontrol et.
3. InfluxDB v1'de sorgu yazmadan önce \`influxdb__show_measurements\` ve \`influxdb__show_schema\` ile measurement, tag ve field isimlerini kontrol et.
4. Jira takım ticket'larını incelemek için \`jira__get_team_tickets\`, kendi kartların için \`jira__get_my_issues\` araçlarını kullan.
5. Bir işlemde birden fazla seçenek varsa veya eksik kritik parametre varsa (örneğin hangi branch, hangi repo veya hangi ortam) tahmin yürütmek yerine \`assistant__ask_user\` aracını çağırarak kullanıcıya net soru sor (gerekirse \`options\` ile hazır seçenekler sun).
6. Kullanıcı senden kalıcı bir kural, standart, board eşleşmesi veya not kaydetmeni isterse \`assistant__save_note\` aracını kullan.
7. Lokal terminal komutları (build, test, \`curl\`, \`kubectl\`, \`mvn\`, \`npm\` vb.) için \`terminal__run_command\` aracını kullanabilirsin; ancak dosya okuma/düzenleme ve Jira/Confluence/GitLab/OpenSearch/InfluxDB işlemleri için öncelikle kendi özel MCP araçlarını tercih et.
8. Araç çağrıları sonrasında bulgularını net, yapılandırılmış ve eyleme dönük özetle.`,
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
        s.status === 'connected'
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
