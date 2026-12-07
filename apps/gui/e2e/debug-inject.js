const { chromium } = require('playwright');
import('playwright').catch(() => {});

(async () => {
  const pw = await (require('playwright') || import('playwright'));
})();
