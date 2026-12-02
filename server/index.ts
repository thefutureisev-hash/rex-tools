import { app } from './app';
import { syncAllMonday } from './leadgen';

const port = Number(process.env.PORT ?? 3001);
app.listen(port, () => console.log(`Quote builder on http://localhost:${port}`));

// Lead Gen: refresh the monday.com numbers every hour
setInterval(() => { syncAllMonday().catch(() => {}); }, 60 * 60_000).unref();
