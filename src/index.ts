import { assertConfig, config } from "./config.js";
import { purgeOldLogs } from "./db.js";
import { createApp } from "./http.js";

assertConfig();
purgeOldLogs();
setInterval(purgeOldLogs, 6 * 60 * 60 * 1000).unref();

const app = createApp();
app.listen(config.port, config.host, () => {
  console.log(`${config.appName} слушает ${config.host}:${config.port}`);
  console.log(`Публичный адрес: ${config.publicUrl}`);
});
