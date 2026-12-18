// Local copies keep manual mode. The Worker authenticates and authorizes every request.
const projectPath = '/granitrans-packing-lists/';
const isPublishedApp = location.origin === 'https://mmarcelino80.github.io'
  && (location.pathname === projectPath || location.pathname === projectPath + 'index.html');
export const extractionWorkerUrl = isPublishedApp
  ? 'https://granitrans-packing-list-extraction.mmarcelino-pt.workers.dev'
  : '';

// The simplified workflow is used when a Worker is configured.
export const logisticsEnabled = true;

export const localGuideQR = isPublishedApp;
