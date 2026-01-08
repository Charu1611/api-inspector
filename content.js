(function () {
  'use strict';

  // Prevent double injection
  if (window.__apiInspectorInjected) {
    return;
  }
  window.__apiInspectorInjected = true;

  // Inject the interception script into the page context
  function injectScript() {
    const script = document.createElement('script');
    script.src = chrome.runtime.getURL('inject.js');
    script.onload = function () {
      this.remove();
    };
    (document.head || document.documentElement).appendChild(script);
  }

  // Listen for messages from the injected script
  window.addEventListener('message', function (event) {
    // Only accept messages from the same window
    if (event.source !== window) {
      return;
    }

    // Check if it's our API request message
    if (event.data && event.data.source === 'api-inspector-inject') {
      // Forward to background script
      chrome.runtime.sendMessage({
        type: 'API_REQUEST_CAPTURED',
        data: event.data.payload
      }).catch(error => {
        // Extension context might be invalidated, that's okay
        console.debug('API Inspector: Could not send message', error.message);
      });
    }

    // Check if it's a user action message
    if (event.data && event.data.source === 'api-inspector-action') {
      // Forward user action to background script
      chrome.runtime.sendMessage({
        type: 'USER_ACTION',
        data: event.data.payload
      }).catch(error => {
        console.debug('API Inspector: Could not send action', error.message);
      });
    }
  });

  // Inject the script
  injectScript();

  console.debug('API Inspector content script loaded');
})();

