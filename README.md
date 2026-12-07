# BY Assistant — On-Premise Kurumsal AI Asistan & MCP Chatbot

API Gateway mühendisliği ve kurumsal on-premise sistemler için geliştirilmiş, **LiteLLM** ve **Model Context Protocol (MCP)** tabanlı lokal web asistanı.

## Özellikler

- **LiteLLM & GitHub Copilot CLI Desteği**: Şirket içi LiteLLM gateway'inin yanı sıra yerel GitHub Copilot CLI (`copilot`) modelleriyle de çalışır. Copilot modeli seçildiğinde şirket içi on-prem araçlar (`jira`, `confluence`, `gitlab`, `opensearch`, `influxdb`, `outlook`) güvenlik amacıyla varsayılan olarak devre dışı bırakılır; yalnızca izin verilen yerel araçlar (`filesystem`, `terminal`, `browser`, `desktop` veya arayüzden seçtikleriniz) sunulur.
- **10 Dahili Stdio MCP Sunucusu (`@modelcontextprotocol/sdk`)**:
  1. **`filesystem`**: Lokal dizin listeleme, dosya okuma, dosya/içerik arama, yazma ve hedefli düzenleme (`FS_ALLOWED_DIRS` ile dizin kısıtlama desteği).
  2. **`jira` (On-Prem Jira Server / DC — REST API v2 & Agile 1.0)**: Kart listeleme/arama (`get_my_issues`, `get_team_tickets`, `search_issues`, `get_issue`), workflow görüntüleme & statü geçişi (`get_issue_transitions`, `transition_issue`), board/sprint yönetimi (`list_boards`, `get_board_configuration`, `list_board_sprints`, `get_board_issues`, `move_issues_to_sprint`, `move_issues_to_backlog`), kart açma/güncelleme/atama/bağlama/worklog/yorum (`create_issue`, `update_issue`, `assign_issue`, `link_issues`, `log_work`, `add_comment`).
  3. **`confluence` (On-Prem Confluence Server / DC — REST API v1)**: CQL/metin araması, sayfa içeriğini okunabilir düz metne çevirerek getirme, space/alt sayfa listeleme, yeni sayfa açma (`create_page`) ve mevcut sayfayı güncelleme/sonuna ekleme (`update_page`).
  4. **`gitlab` (On-Prem GitLab REST API v4 + Lokal Git)**: Proje arama, branch/dosya okuma, token'ı `.git/config`'e kaydetmeden güvenli `clone_project`, salt okunur `git_inspect` ve mutasyon yapan `git_exec`.
  5. **`opensearch` (On-Prem OpenSearch)**: Index listeleme, düzleştirilmiş mapping okuma, log arama ve terms aggregation ile hata analizi.
  6. **`influxdb` (On-Prem InfluxDB v1 / InfluxQL)**: Veritabanı/measurement/tag/field keşfi ve sıkı salt okunur doğrulamalı (`SELECT`/`SHOW` only) metrik sorgulama.
  7. **`terminal` (Lokal Terminal — Git Bash / PowerShell / CMD / zsh / bash)**: Onay mekanizmalı (`ask`/`auto`) lokal shell komutları çalıştırma (`run_command`), Windows'ta Git Bash otomatik algılama (`TERMINAL_SHELL=auto|git-bash|powershell|cmd`, `TERMINAL_SHELL_PATH`), zaman aşımı koruması, tehlikeli komut engelleme ve kurulu CLI araçlarını keşfetme (`get_environment_info`).
  8. **`outlook` (Windows Classic Outlook COM — Salt Okunur)**: Açık olan şirket Outlook oturumundan yalnızca okuma amaçlı mail listeleme, tarih/saat aralığı (`received_after`), doğrudan `To` filtresi (`only_direct_to`), konu/gönderen/anahtar kelime araması ve mail içeriği okuma (mail gönderme/silme yoktur).
  9. **`browser` (Chrome / Edge UI Otomasyonu — `playwright-core`)**: Ekstra tarayıcı indirmeden sistemdeki Chrome/Edge'i (veya `BROWSER_CDP_URL` ile açık Chrome'u) kullanarak sayfa açma, etkileşimli eleman snapshot'ı (`get_page_snapshot`), tıklama (`click`), form doldurma (`fill`), ekran görüntüsü (`take_screenshot`) ve konsol hatalarını okuma (`get_console_errors`).
  10. **`desktop` (Windows Masaüstü & Pencere Otomasyonu — UI Automation)**: Açık pencereleri listeleme (`list_windows`), pencere içi metin ve butonları okuma (`inspect_window`), pencereye geçiş (`focus_window`), butona tıklama (`click_element`), Türkçe karakter uyumlu mesaj yazma (`type_text`) ve ekran görüntüsü alma (`capture_screenshot`).
- **Notlar & System Prompt Yönetimi**: Lokal clone standartları, Jira board/proje eşleşmeleri, OpenSearch/InfluxDB alan notları ve özel system prompt her sohbette asistana otomatik iletilir.
- **Şeffaf Araç İzleme & Yazma Onayı**:
  - Sohbet içinde çalışan her MCP aracının parametreleri ve çıktıları canlı olarak görüntülenir.
  - Okuma (`READ`) araçları otomatik çalışır; yazma (`WRITE`) araçları arayüzden **Onay Sor** veya **Otomatik** modunda yönetilebilir.
  - Asistan belirsiz durumlarda tıklanabilir seçeneklerle size soru (`ask_user`) sorabilir.
- **Kurumsal TLS / Self-Signed SSL Desteği**: `ALLOW_INSECURE_TLS=true` veya `CUSTOM_CA_CERT_PATH=/path/to/corp-ca.pem` ile tüm on-prem servislere ve `git` komutlarına sorunsuz bağlanır.

---

## Kurulum ve Çalıştırma

### 1. Bağımlılıkları Yükleyin

```bash
npm install
```

### 2. `.env` Dosyasını Hazırlayın

```bash
cp .env.example .env
```

`.env` dosyasında kullandığınız şirket servislerinin adreslerini ve token/kimlik bilgilerini doldurun. Yapılandırmadığınız servisler uygulamanın açılmasını engellemez; arayüzdeki **MCP Araçları & Bağlantılar** penceresinde eksik değişkenler listelenir.

### 3. Geliştirme veya Production Modunda Başlatın

**Production (tek komut, tek port `http://127.0.0.1:3001`):**
```bash
npm run build
npm start
```

**Geliştirme Modu (Backend `:3001` + Vite HMR `:5173`):**
```bash
npm run dev
```

---

## Harici Özel MCP Sunucusu Ekleme

Kök dizinde `mcp-servers.example.json` dosyasını `mcp-servers.json` olarak kopyalayarak şirket içi ekstra stdio MCP sunucularınızı bağlayabilirsiniz:

```bash
cp mcp-servers.example.json mcp-servers.json
```

---

## Test & Doğrulama Komutları

```bash
npm run typecheck
npm run build
npm test
```
