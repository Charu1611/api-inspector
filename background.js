const requestStore = new Map();
const captureState = new Map();
const lastActionStore = new Map();

// Initialize capture state for a tab
function initTab(tabId) {
  if (!requestStore.has(tabId)) {
    requestStore.set(tabId, []);
  }
  if (!captureState.has(tabId)) {
    captureState.set(tabId, { isPaused: false });
  }
  if (!lastActionStore.has(tabId)) {
    lastActionStore.set(tabId, {
      type: 'pageload',
      label: 'Page Load',
      timestamp: Date.now(),
      actionId: 'action-initial'
    });
  }
}

// Clean up when tab is closed
chrome.tabs.onRemoved.addListener((tabId) => {
  requestStore.delete(tabId);
  captureState.delete(tabId);
  lastActionStore.delete(tabId);
});

// Track page URLs to detect navigation to a different page
const tabUrls = new Map();

// Listen for tab navigation - reset data when navigating to a new page
chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.status === 'loading' && changeInfo.url) {
    const previousUrl = tabUrls.get(tabId);
    const newUrl = changeInfo.url;

    // Check if this is a navigation to a different origin
    try {
      const prevOrigin = previousUrl ? new URL(previousUrl).origin : null;
      const newOrigin = new URL(newUrl).origin;

      if (prevOrigin && prevOrigin !== newOrigin) {
        // Different origin - clear data for this tab
        requestStore.set(tabId, []);
        captureState.set(tabId, { isPaused: false });
        lastActionStore.set(tabId, {
          type: 'pageload',
          label: 'Page Load',
          timestamp: Date.now(),
          actionId: `action-${Date.now()}`
        });

        // Notify side panel if open
        broadcastToSidePanel(tabId, { type: 'REQUESTS_CLEARED' });
      }
    } catch (e) {
      // URL parsing failed, ignore
    }

    tabUrls.set(tabId, newUrl);
  }
});

// Also track initial tab URL
chrome.tabs.onActivated.addListener(async (activeInfo) => {
  try {
    const tab = await chrome.tabs.get(activeInfo.tabId);
    if (tab.url) {
      tabUrls.set(activeInfo.tabId, tab.url);
    }
  } catch (e) {
    // Tab might not exist
  }
});

// Open side panel when extension icon is clicked
chrome.action.onClicked.addListener((tab) => {
  chrome.sidePanel.open({ tabId: tab.id });
});

// Track active side panel connections per tab
const activePanels = new Map();

// Listen for side panel connections
chrome.runtime.onConnect.addListener((port) => {
  if (port.name === 'sidepanel') {
    const tabId = port.sender?.tab?.id;

    // If tabId is not available from sender, we'll get it from the first message
    port.onMessage.addListener((message) => {
      if (message.type === 'PANEL_INIT' && message.tabId) {
        activePanels.set(message.tabId, port);
      }
    });

    // When side panel is closed, clear data for that tab
    port.onDisconnect.addListener(() => {
      // Find which tab this port was for
      for (const [tabId, p] of activePanels.entries()) {
        if (p === port) {
          // Clear all data for this tab
          requestStore.set(tabId, []);
          captureState.set(tabId, { isPaused: false });
          lastActionStore.set(tabId, {
            type: 'pageload',
            label: 'Page Load',
            timestamp: Date.now(),
            actionId: `action-${Date.now()}`
          });
          activePanels.delete(tabId);
          console.debug('Side panel closed, data cleared for tab:', tabId);
          break;
        }
      }
    });
  }
});

// ============================================
// REQUEST CLASSIFICATION
// ============================================

// Browser noise domains
const BROWSER_DOMAINS = [
  'google.com',
  'gstatic.com',
  'googleapis.com',
  'googlesyndication.com',
  'doubleclick.net',
  'googleadservices.com',
  'google-analytics.com',
  'chrome-extension://',
  'clients2.google.com',
  'update.googleapis.com',
  'accounts.google.com'
];

// Static asset extensions
const STATIC_EXTENSIONS = [
  '.png', '.jpg', '.jpeg', '.gif', '.svg', '.webp', '.ico', '.bmp',
  '.mp4', '.mp3', '.webm', '.ogg', '.wav', '.avi',
  '.woff', '.woff2', '.ttf', '.otf', '.eot',
  '.css'
];

/**
 * Classify a request into a category
 * @param {string} url - The request URL
 * @param {string} pageDomain - The current page domain
 * @returns {'api' | 'third-party' | 'static' | 'browser'}
 */
function classifyRequest(url, pageDomain) {
  try {
    // Handle chrome-extension:// URLs
    if (url.startsWith('chrome-extension://')) {
      return 'browser';
    }

    const parsed = new URL(url);
    const requestDomain = parsed.hostname.toLowerCase();
    const pathname = parsed.pathname.toLowerCase();

    // 1. Check for browser noise domains
    for (const browserDomain of BROWSER_DOMAINS) {
      if (requestDomain.includes(browserDomain.replace('https://', '').replace('http://', ''))) {
        return 'browser';
      }
    }

    // 2. Check for static assets by extension
    for (const ext of STATIC_EXTENSIONS) {
      if (pathname.endsWith(ext)) {
        return 'static';
      }
    }

    // 3. Check for third-party (different domain)
    if (pageDomain && requestDomain !== pageDomain.toLowerCase()) {
      // Check if it's a subdomain of the page domain
      if (!requestDomain.endsWith('.' + pageDomain.toLowerCase())) {
        return 'third-party';
      }
    }

    // 4. Default to API
    return 'api';

  } catch (e) {
    // If URL parsing fails, assume it's an API
    return 'api';
  }
}

// ============================================
// MESSAGE HANDLING
// ============================================

// Handle messages from content scripts and side panel
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const tabId = sender.tab?.id || message.tabId;

  switch (message.type) {
    case 'API_REQUEST_CAPTURED':
      handleNewRequest(tabId, message.data);
      sendResponse({ success: true });
      break;

    case 'USER_ACTION':
      // Store the last user action for this tab
      initTab(tabId);
      lastActionStore.set(tabId, message.data);
      sendResponse({ success: true });
      break;

    case 'GET_REQUESTS':
      initTab(message.tabId);
      sendResponse({
        requests: requestStore.get(message.tabId) || [],
        isPaused: captureState.get(message.tabId)?.isPaused || false
      });
      break;

    case 'CLEAR_REQUESTS':
      // Clear requests
      requestStore.set(message.tabId, []);
      // Reset action store to fresh "Page Load" state
      lastActionStore.set(message.tabId, {
        type: 'pageload',
        label: 'Page Load',
        timestamp: Date.now(),
        actionId: `action-${Date.now()}`
      });
      broadcastToSidePanel(message.tabId, { type: 'REQUESTS_CLEARED' });
      sendResponse({ success: true });
      break;

    case 'TOGGLE_PAUSE':
      const state = captureState.get(message.tabId) || { isPaused: false };
      state.isPaused = !state.isPaused;
      captureState.set(message.tabId, state);
      broadcastToSidePanel(message.tabId, {
        type: 'PAUSE_STATE_CHANGED',
        isPaused: state.isPaused
      });
      sendResponse({ isPaused: state.isPaused });
      break;

    case 'GET_PAUSE_STATE':
      initTab(message.tabId);
      sendResponse({ isPaused: captureState.get(message.tabId)?.isPaused || false });
      break;
  }

  return true; // Keep message channel open for async response
});

// Handle new captured request
function handleNewRequest(tabId, requestData) {
  initTab(tabId);

  // Check if paused
  if (captureState.get(tabId)?.isPaused) {
    return;
  }

  const requests = requestStore.get(tabId);

  // Add unique ID
  requestData.id = `${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;

  // Classify the request
  requestData.category = classifyRequest(requestData.url, requestData.pageDomain);

  // Ensure triggeredBy is present (fallback to stored action)
  if (!requestData.triggeredBy) {
    requestData.triggeredBy = lastActionStore.get(tabId) || {
      type: 'pageload',
      label: 'Page Load',
      timestamp: Date.now(),
      actionId: 'action-unknown'
    };
  }

  // Truncate large response bodies (1MB limit)
  if (requestData.responseBody && requestData.responseBody.length > 1048576) {
    requestData.responseBody = requestData.responseBody.substring(0, 1048576) + '\n\n[Response truncated - exceeded 1MB]';
    requestData.truncated = true;
  }

  requests.unshift(requestData); // Add to beginning (newest first)

  // Keep only last 500 requests per tab
  if (requests.length > 500) {
    requests.pop();
  }

  // Notify side panel of new request
  broadcastToSidePanel(tabId, {
    type: 'NEW_REQUEST',
    data: requestData
  });
}

// Send message to side panel
async function broadcastToSidePanel(tabId, message) {
  try {
    // Get all extension views (includes side panel)
    const views = await chrome.runtime.getContexts({
      contextTypes: ['SIDE_PANEL']
    });

    // Send message to side panel
    if (views.length > 0) {
      chrome.runtime.sendMessage({ ...message, tabId });
    }
  } catch (error) {
    // Side panel might not be open, that's fine
    console.debug('Side panel not available:', error.message);
  }
}

console.log('API Inspector background service worker initialized');
