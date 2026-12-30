import { createApp } from './app.js';
import { getLiteLLMConfig, getServerPort } from './env.js';
import { McpManager } from './mcp/manager.js';
import { CredentialManager } from './security/credentialManager.js';
import { DataStore } from './store/dataStore.js';

async function main() {
  const credentialManager = new CredentialManager();
  await credentialManager.init();
  const credOverview = credentialManager.getOverview();

  const litellmCfg = getLiteLLMConfig();
  const dataStore = new DataStore(undefined, litellmCfg.defaultModel);
  await dataStore.init();

  const mcpManager = new McpManager();
  await mcpManager.initAll(
    dataStore.getDisabledMcpServers(),
    dataStore.getDisabledMcpTools(),
  );

  const app = createApp({ dataStore, mcpManager, credentialManager });
  const port = getServerPort();

  const server = app.listen(port, '127.0.0.1', () => {
    const servers = mcpManager.getServersInfo();
    const readyCount = servers.filter((s) => s.status === 'connected').length;
    console.log(`[by-assistant] Sunucu http://127.0.0.1:${port} adresinde çalışıyor.`);
    console.log(
      `[by-assistant] Kimlik Kasası: ${credOverview.backendLabel} (${credOverview.storedCount} kayıtlı).`,
    );
    if (credOverview.envPlaintextCount > 0) {
      console.log(
        `[by-assistant] İpucu: .env dosyasında ${credOverview.envPlaintextCount} düz metin kimlik bilgisi bulundu; arayüzdeki "Kimlik Bilgileri" ekranından kasaya taşıyabilirsiniz.`,
      );
    }
    console.log(
      `[by-assistant] MCP Sunucuları: ${servers.length} bağlandı (${readyCount} tam yapılandırılmış).`,
    );
  });

  // Disable Node's default 5-minute requestTimeout so long SSE/agent turns stay alive
  server.requestTimeout = 0;
  server.headersTimeout = 0;
  server.timeout = 0;

  const shutdown = async () => {
    console.log('\n[by-assistant] Kapatılıyor...');
    server.close();
    await mcpManager.closeAll();
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error('[by-assistant] Başlatma hatası:', err);
  process.exit(1);
});
