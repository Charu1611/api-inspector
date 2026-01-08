(function () {
  'use strict';

  // Prevent double injection
  if (window.__apiInspectorActive) {
    return;
  }
  window.__apiInspectorActive = true;

  // ============================================
  // USER ACTION TRACKING
  // ============================================

  // Store the last user action that could trigger API calls
  let lastUserAction = {
    type: 'pageload',
    label: 'Page Load',
    timestamp: Date.now(),
    actionId: `action-${Date.now()}`
  };

  // Send action update to content script
  function sendActionUpdate(action) {
    try {
      window.postMessage({
        source: 'api-inspector-action',
        payload: action
      }, '*');
    } catch (e) {
      console.debug('API Inspector: Failed to send action', e);
    }
  }

  // Capture click events
  document.addEventListener('click', function (event) {
    const target = event.target;
    let label = 'Click';

    // Try to get a meaningful label
    if (target.id) {
      label = `Click: #${target.id}`;
    } else if (target.className && typeof target.className === 'string') {
      const firstClass = target.className.split(' ')[0];
      if (firstClass) {
        label = `Click: .${firstClass}`;
      }
    } else if (target.tagName) {
      label = `Click: <${target.tagName.toLowerCase()}>`;
    }

    // Check for button text
    if (target.tagName === 'BUTTON' || target.tagName === 'A') {
      const text = (target.textContent || '').trim().substring(0, 20);
      if (text) {
        label = `Click: "${text}"`;
      }
    }

    lastUserAction = {
      type: 'click',
      label: label,
      timestamp: Date.now(),
      actionId: `action-${Date.now()}`
    };

    sendActionUpdate(lastUserAction);
  }, true);

  // Capture form submit events
  document.addEventListener('submit', function (event) {
    const form = event.target;
    let label = 'Form Submit';

    if (form.id) {
      label = `Submit: #${form.id}`;
    } else if (form.name) {
      label = `Submit: ${form.name}`;
    } else if (form.action) {
      try {
        const actionUrl = new URL(form.action, window.location.href);
        label = `Submit: ${actionUrl.pathname}`;
      } catch { }
    }

    lastUserAction = {
      type: 'submit',
      label: label,
      timestamp: Date.now(),
      actionId: `action-${Date.now()}`
    };

    sendActionUpdate(lastUserAction);
  }, true);

  // Initial page load action
  sendActionUpdate(lastUserAction);

  // ============================================
  // HELPERS
  // ============================================

  // Helper to safely clone headers
  function headersToObject(headers) {
    const obj = {};
    try {
      if (headers instanceof Headers) {
        headers.forEach((value, key) => {
          obj[key] = value;
        });
      } else if (typeof headers === 'object') {
        Object.assign(obj, headers);
      }
    } catch (e) {
      // Headers might not be iterable in some cases
    }
    return obj;
  }

  // Helper to safely get request body
  function safeStringify(data) {
    if (data === null || data === undefined) {
      return null;
    }
    if (typeof data === 'string') {
      return data;
    }
    try {
      if (data instanceof FormData) {
        const obj = {};
        data.forEach((value, key) => {
          obj[key] = value instanceof File ? `[File: ${value.name}]` : value;
        });
        return JSON.stringify(obj);
      }
      if (data instanceof URLSearchParams) {
        return data.toString();
      }
      if (data instanceof Blob) {
        return `[Blob: ${data.size} bytes, type: ${data.type}]`;
      }
      if (data instanceof ArrayBuffer || ArrayBuffer.isView(data)) {
        return `[Binary data: ${data.byteLength || data.length} bytes]`;
      }
      return JSON.stringify(data);
    } catch (e) {
      return '[Unable to serialize body]';
    }
  }

  // Get current page domain for classification
  function getPageDomain() {
    try {
      return window.location.hostname;
    } catch {
      return '';
    }
  }

  // Send captured request to content script
  function sendToContentScript(data) {
    // Attach current user action to request
    data.triggeredBy = { ...lastUserAction };
    data.pageDomain = getPageDomain();

    try {
      window.postMessage({
        source: 'api-inspector-inject',
        payload: data
      }, '*');
    } catch (e) {
      console.debug('API Inspector: Failed to send message', e);
    }
  }

  // ============================================
  // FETCH INTERCEPTION
  // ============================================

  const originalFetch = window.fetch;

  window.fetch = async function (...args) {
    const startTime = Date.now();
    const request = args[0] instanceof Request ? args[0] : new Request(...args);
    const options = args[1] || {};

    // Extract request info
    const requestData = {
      type: 'fetch',
      method: (request.method || options.method || 'GET').toUpperCase(),
      url: request.url || args[0],
      requestHeaders: {},
      requestBody: null,
      startTime: new Date(startTime).toISOString(),
    };

    // Get request headers
    try {
      if (request.headers) {
        requestData.requestHeaders = headersToObject(request.headers);
      }
      if (options.headers) {
        Object.assign(requestData.requestHeaders, headersToObject(options.headers));
      }
    } catch (e) { }

    // Get request body
    try {
      if (options.body) {
        requestData.requestBody = safeStringify(options.body);
      } else if (args[0] instanceof Request) {
        // Clone the request to read the body without consuming it
        const clonedRequest = request.clone();
        requestData.requestBody = await clonedRequest.text().catch(() => null);
      }
    } catch (e) { }

    // Make the actual request
    let response;
    let error = null;

    try {
      response = await originalFetch.apply(this, args);
    } catch (e) {
      error = e;
      requestData.status = 0;
      requestData.statusText = e.message || 'Network Error';
      requestData.duration = Date.now() - startTime;
      requestData.error = true;
      sendToContentScript(requestData);
      throw e;
    }

    // Extract response info
    requestData.status = response.status;
    requestData.statusText = response.statusText;
    requestData.duration = Date.now() - startTime;
    requestData.responseHeaders = headersToObject(response.headers);
    requestData.error = !response.ok;

    // Clone response to read body without consuming it
    try {
      const clonedResponse = response.clone();
      requestData.responseBody = await clonedResponse.text().catch(() => null);
    } catch (e) {
      requestData.responseBody = '[Unable to read response body]';
    }

    sendToContentScript(requestData);

    return response;
  };

  // ============================================
  // XHR INTERCEPTION
  // ============================================

  const originalXHROpen = XMLHttpRequest.prototype.open;
  const originalXHRSend = XMLHttpRequest.prototype.send;
  const originalXHRSetRequestHeader = XMLHttpRequest.prototype.setRequestHeader;

  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    this.__apiInspector = {
      method: method.toUpperCase(),
      url: url,
      requestHeaders: {},
      startTime: null
    };
    return originalXHROpen.apply(this, [method, url, ...rest]);
  };

  XMLHttpRequest.prototype.setRequestHeader = function (name, value) {
    if (this.__apiInspector) {
      this.__apiInspector.requestHeaders[name] = value;
    }
    return originalXHRSetRequestHeader.apply(this, [name, value]);
  };

  XMLHttpRequest.prototype.send = function (body) {
    if (this.__apiInspector) {
      const inspector = this.__apiInspector;
      inspector.startTime = Date.now();
      inspector.requestBody = safeStringify(body);

      // Capture the current action at send time
      const capturedAction = { ...lastUserAction };
      const pageDomain = getPageDomain();

      // Listen for completion
      this.addEventListener('loadend', function () {
        const requestData = {
          type: 'xhr',
          method: inspector.method,
          url: inspector.url,
          requestHeaders: inspector.requestHeaders,
          requestBody: inspector.requestBody,
          startTime: new Date(inspector.startTime).toISOString(),
          status: this.status,
          statusText: this.statusText,
          duration: Date.now() - inspector.startTime,
          responseHeaders: {},
          responseBody: null,
          error: this.status === 0 || this.status >= 400,
          triggeredBy: capturedAction,
          pageDomain: pageDomain
        };

        // Parse response headers
        try {
          const headerString = this.getAllResponseHeaders();
          if (headerString) {
            headerString.split('\r\n').forEach(line => {
              const parts = line.split(': ');
              if (parts.length === 2) {
                requestData.responseHeaders[parts[0].toLowerCase()] = parts[1];
              }
            });
          }
        } catch (e) { }

        // Get response body
        try {
          if (this.responseType === '' || this.responseType === 'text') {
            requestData.responseBody = this.responseText;
          } else if (this.responseType === 'json') {
            requestData.responseBody = JSON.stringify(this.response);
          } else {
            requestData.responseBody = `[${this.responseType} response]`;
          }
        } catch (e) {
          requestData.responseBody = '[Unable to read response]';
        }

        // Send with attached action
        try {
          window.postMessage({
            source: 'api-inspector-inject',
            payload: requestData
          }, '*');
        } catch (e) {
          console.debug('API Inspector: Failed to send message', e);
        }
      });
    }

    return originalXHRSend.apply(this, [body]);
  };

  console.debug('API Inspector network interception active');
})();
