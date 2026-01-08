(function () {
  'use strict';

  // ============================================
  // STATE
  // ============================================

  let allRequests = [];
  let filteredRequests = [];
  let currentTabId = null;
  let isPaused = false;
  let selectedRequest = null;

  // Phase 2 state
  let currentView = 'flat'; // 'flat' | 'flow' | 'action' | 'domain' | 'endpoint'
  let diffMode = false;
  let diffRequestA = null;
  let diffRequestB = null;

  // Category filter state (default: show only API)
  let categoryFilters = {
    api: true,
    'third-party': false,
    static: false,
    browser: false
  };

  const GEMINI_API_KEY = CONFIG.GEMINI_API_KEY;


  // ============================================
  // DOM ELEMENTS
  // ============================================

  const elements = {
    requestList: document.getElementById('request-list'),
    emptyState: document.getElementById('empty-state'),
    requestCount: document.getElementById('request-count'),
    searchInput: document.getElementById('search-input'),
    methodFilter: document.getElementById('method-filter'),
    statusFilter: document.getElementById('status-filter'),
    typeFilter: document.getElementById('type-filter'), // Phase 2
    pauseBtn: document.getElementById('pause-btn'),
    clearBtn: document.getElementById('clear-btn'),
    pauseBanner: document.getElementById('pause-banner'),
    detailPanel: document.getElementById('detail-panel'),
    detailClose: document.getElementById('detail-close'),
    detailMethod: document.getElementById('detail-method'),
    detailTypeBadge: document.getElementById('detail-type-badge'), // Phase 2
    detailUrl: document.getElementById('detail-url'),
    detailStatus: document.getElementById('detail-status'),
    detailDuration: document.getElementById('detail-duration'),
    detailTime: document.getElementById('detail-time'),
    tabs: document.querySelectorAll('.detail-tabs .tab'),
    tabContents: {
      'request-headers': document.querySelector('#request-headers code'),
      'request-body': document.querySelector('#request-body code'),
      'response-headers': document.querySelector('#response-headers code'),
      'response-body': document.querySelector('#response-body code'),
    },
    insightSlow: document.getElementById('insight-slow'),
    insightDuplicates: document.getElementById('insight-duplicates'),
    insightTotalTime: document.getElementById('insight-total-time'),
    viewToggles: document.querySelectorAll('.toggle-btn'),
    diffModeBtn: document.getElementById('diff-mode-btn'),
    diffBanner: document.getElementById('diff-banner'),
    diffStatus: document.getElementById('diff-status'),
    diffCancel: document.getElementById('diff-cancel'),
    diffPanel: document.getElementById('diff-panel'),
    diffClose: document.getElementById('diff-close'),
    diffMethod: document.getElementById('diff-method'),
    diffTimeA: document.getElementById('diff-time-a'),
    diffTimeB: document.getElementById('diff-time-b'),
    diffBody: document.querySelector('#diff-body code'),
    replayHeaders: document.getElementById('replay-headers'),
    replayBody: document.getElementById('replay-body'),
    replaySend: document.getElementById('replay-send'),
    replayResponse: document.getElementById('replay-response'),
    replayResponseStatus: document.getElementById('replay-response-status'),
    replayResponseTime: document.getElementById('replay-response-time'),
    replayResponseBody: document.getElementById('replay-response-body'),
    aiExplainBtn: document.getElementById('ai-explain-btn'),
    aiLoading: document.getElementById('ai-loading'),
    aiError: document.getElementById('ai-error'),
    aiErrorMessage: document.getElementById('ai-error-message'),
    aiResult: document.getElementById('ai-result'),
    aiResultContent: document.getElementById('ai-result-content'),
    filterApi: document.getElementById('filter-api'),
    filterThirdParty: document.getElementById('filter-third-party'),
    filterStatic: document.getElementById('filter-static'),
    filterBrowser: document.getElementById('filter-browser'),
  };

  // ============================================
  // INITIALIZATION
  // ============================================

  async function init() {
    // Get current tab
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    currentTabId = tab?.id;

    if (!currentTabId) {
      console.error('Could not get current tab');
      return;
    }

    const port = chrome.runtime.connect({ name: 'sidepanel' });
    port.postMessage({ type: 'PANEL_INIT', tabId: currentTabId });

    // Load existing requests
    await loadRequests();

    // Set up event listeners
    setupEventListeners();

    // Listen for real-time updates
    setupMessageListener();

    console.debug('API Inspector panel initialized for tab:', currentTabId);
  }

  async function loadRequests() {
    try {
      const response = await chrome.runtime.sendMessage({
        type: 'GET_REQUESTS',
        tabId: currentTabId
      });

      allRequests = response.requests || [];
      isPaused = response.isPaused || false;

      updatePauseState();
      applyFilters();
    } catch (error) {
      console.error('Failed to load requests:', error);
    }
  }

  // ============================================
  // EVENT LISTENERS
  // ============================================

  function setupEventListeners() {
    // Search
    elements.searchInput.addEventListener('input', debounce(applyFilters, 150));

    // Filters
    elements.methodFilter.addEventListener('change', applyFilters);
    elements.statusFilter.addEventListener('change', applyFilters);
    elements.typeFilter.addEventListener('change', applyFilters); // Phase 2

    // Pause/Resume
    elements.pauseBtn.addEventListener('click', togglePause);

    // Clear
    elements.clearBtn.addEventListener('click', clearRequests);

    // Detail panel close
    elements.detailClose.addEventListener('click', closeDetailPanel);

    // Tabs
    elements.tabs.forEach(tab => {
      tab.addEventListener('click', () => switchTab(tab.dataset.tab));
    });

    // Keyboard shortcuts
    document.addEventListener('keydown', handleKeyboard);

    // Phase 2: View toggles
    elements.viewToggles.forEach(btn => {
      btn.addEventListener('click', () => {
        elements.viewToggles.forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        currentView = btn.dataset.view;
        renderRequestList();
      });
    });

    // Phase 2: Diff mode
    elements.diffModeBtn.addEventListener('click', toggleDiffMode);
    elements.diffCancel.addEventListener('click', cancelDiffMode);
    elements.diffClose.addEventListener('click', closeDiffPanel);

    // Phase 2: Replay
    elements.replaySend.addEventListener('click', sendReplay);

    // Phase 3: AI Explain
    elements.aiExplainBtn.addEventListener('click', explainWithAI);

    // Category filters
    elements.filterApi.addEventListener('change', handleCategoryFilterChange);
    elements.filterThirdParty.addEventListener('change', handleCategoryFilterChange);
    elements.filterStatic.addEventListener('change', handleCategoryFilterChange);
    elements.filterBrowser.addEventListener('change', handleCategoryFilterChange);
  }

  function handleCategoryFilterChange() {
    categoryFilters = {
      api: elements.filterApi.checked,
      'third-party': elements.filterThirdParty.checked,
      static: elements.filterStatic.checked,
      browser: elements.filterBrowser.checked
    };
    applyFilters();
  }

  function setupMessageListener() {
    chrome.runtime.onMessage.addListener((message) => {
      // Only handle messages for our tab
      if (message.tabId && message.tabId !== currentTabId) {
        return;
      }

      switch (message.type) {
        case 'NEW_REQUEST':
          handleNewRequest(message.data);
          break;
        case 'REQUESTS_CLEARED':
          handleRequestsCleared();
          break;
        case 'PAUSE_STATE_CHANGED':
          isPaused = message.isPaused;
          updatePauseState();
          break;
      }
    });
  }

  function handleKeyboard(e) {
    // Escape to close panels or cancel diff mode
    if (e.key === 'Escape') {
      if (diffMode) {
        cancelDiffMode();
      } else if (selectedRequest) {
        closeDetailPanel();
      }
    }

    // Ctrl/Cmd + K to focus search
    if ((e.ctrlKey || e.metaKey) && e.key === 'k') {
      e.preventDefault();
      elements.searchInput.focus();
    }
  }

  // ============================================
  // REQUEST HANDLING
  // ============================================

  function handleNewRequest(request) {
    allRequests.unshift(request);
    applyFilters();
  }

  function handleRequestsCleared() {
    allRequests = [];
    filteredRequests = [];
    closeDetailPanel();
    cancelDiffMode();
    renderRequestList();
  }

  async function togglePause() {
    try {
      const response = await chrome.runtime.sendMessage({
        type: 'TOGGLE_PAUSE',
        tabId: currentTabId
      });
      isPaused = response.isPaused;
      updatePauseState();
    } catch (error) {
      console.error('Failed to toggle pause:', error);
    }
  }

  async function clearRequests() {
    try {
      await chrome.runtime.sendMessage({
        type: 'CLEAR_REQUESTS',
        tabId: currentTabId
      });
    } catch (error) {
      console.error('Failed to clear requests:', error);
    }
  }

  function updatePauseState() {
    if (isPaused) {
      elements.pauseBtn.classList.add('paused');
      elements.pauseBanner.classList.remove('hidden');
    } else {
      elements.pauseBtn.classList.remove('paused');
      elements.pauseBanner.classList.add('hidden');
    }
  }

  // ============================================
  // FILTERING
  // ============================================

  function applyFilters() {
    const searchTerm = elements.searchInput.value.toLowerCase().trim();
    const methodFilter = elements.methodFilter.value;
    const statusFilter = elements.statusFilter.value;
    const typeFilter = elements.typeFilter.value; // Phase 2

    filteredRequests = allRequests.filter(request => {
      // Search filter
      if (searchTerm && !request.url.toLowerCase().includes(searchTerm)) {
        return false;
      }

      // Method filter
      if (methodFilter && request.method !== methodFilter) {
        return false;
      }

      // Phase 2: Type filter
      if (typeFilter && request.type !== typeFilter) {
        return false;
      }

      // Category filter
      const category = request.category || 'api';
      if (!categoryFilters[category]) {
        return false;
      }

      // Status filter
      if (statusFilter) {
        const status = request.status;
        switch (statusFilter) {
          case 'success':
            if (status < 200 || status >= 300) return false;
            break;
          case 'redirect':
            if (status < 300 || status >= 400) return false;
            break;
          case 'client-error':
            if (status < 400 || status >= 500) return false;
            break;
          case 'server-error':
            if (status < 500 || status >= 600) return false;
            break;
          case 'error':
            if (status !== 0) return false;
            break;
        }
      }

      return true;
    });

    updatePerformanceInsights(); // Phase 2
    renderRequestList();
  }

  // ============================================
  // PHASE 2: PERFORMANCE INSIGHTS
  // ============================================

  function updatePerformanceInsights() {
    const SLOW_THRESHOLD = 1000;

    // Count slow requests
    const slowRequests = filteredRequests.filter(r => r.duration > SLOW_THRESHOLD);
    const slowCount = slowRequests.length;

    // Count duplicates (same method + normalized endpoint)
    const endpointCounts = new Map();
    filteredRequests.forEach(r => {
      const key = `${r.method}:${normalizeEndpoint(r.url)}`;
      endpointCounts.set(key, (endpointCounts.get(key) || 0) + 1);
    });
    const duplicateCount = Array.from(endpointCounts.values())
      .filter(count => count > 1)
      .reduce((sum, count) => sum + count, 0);

    // Total API time
    const totalTime = filteredRequests.reduce((sum, r) => sum + (r.duration || 0), 0);

    // Update UI
    elements.insightSlow.querySelector('span').textContent = `${slowCount} slow`;
    elements.insightSlow.classList.toggle('has-issues', slowCount > 0);

    elements.insightDuplicates.querySelector('span').textContent = `${duplicateCount} duplicates`;
    elements.insightDuplicates.classList.toggle('has-issues', duplicateCount > 0);

    elements.insightTotalTime.querySelector('span').textContent = formatDuration(totalTime);
  }

  function formatDuration(ms) {
    if (ms < 1000) return `${ms}ms total`;
    if (ms < 60000) return `${(ms / 1000).toFixed(1)}s total`;
    return `${(ms / 60000).toFixed(1)}m total`;
  }

  // ============================================
  // RENDERING
  // ============================================

  function renderRequestList() {
    // Update count
    elements.requestCount.textContent = `${filteredRequests.length} request${filteredRequests.length !== 1 ? 's' : ''}`;

    // Show/hide empty state
    if (filteredRequests.length === 0) {
      elements.emptyState.classList.remove('hidden');
      const cards = elements.requestList.querySelectorAll('.request-card, .group-header, .group-content');
      cards.forEach(card => card.remove());
      return;
    }

    elements.emptyState.classList.add('hidden');

    // Clear and rebuild list
    elements.requestList.innerHTML = '';

    if (currentView === 'flat') {
      renderFlatList();
    } else if (currentView === 'flow') {
      renderFlowView();
    } else if (currentView === 'action') {
      renderGroupedByAction();
    } else if (currentView === 'domain') {
      renderGroupedByDomain();
    } else if (currentView === 'endpoint') {
      renderGroupedByEndpoint();
    }
  }

  function renderFlatList() {
    filteredRequests.forEach(request => {
      const card = createRequestCard(request);
      elements.requestList.appendChild(card);
    });
  }

  function renderGroupedByDomain() {
    const groups = new Map();

    filteredRequests.forEach(request => {
      const domain = getDomain(request.url);
      if (!groups.has(domain)) {
        groups.set(domain, []);
      }
      groups.get(domain).push(request);
    });

    renderGroups(groups);
  }

  function renderGroupedByEndpoint() {
    const groups = new Map();

    filteredRequests.forEach(request => {
      const pattern = normalizeEndpoint(request.url);
      if (!groups.has(pattern)) {
        groups.set(pattern, []);
      }
      groups.get(pattern).push(request);
    });

    renderGroups(groups);
  }

  // ============================================
  // FLOW / WATERFALL VIEW
  // ============================================

  function renderFlowView() {
    const SLOW_THRESHOLD = 1000;

    // Sort by startTime (oldest first for waterfall)
    const sortedRequests = [...filteredRequests].sort((a, b) => {
      return new Date(a.startTime) - new Date(b.startTime);
    });

    if (sortedRequests.length === 0) return;

    // Calculate time boundaries for the waterfall
    const firstStart = new Date(sortedRequests[0].startTime).getTime();
    let lastEnd = firstStart;
    sortedRequests.forEach(r => {
      const end = new Date(r.startTime).getTime() + (r.duration || 0);
      if (end > lastEnd) lastEnd = end;
    });
    const totalRange = Math.max(lastEnd - firstStart, 1); // Avoid division by zero

    // Create flow container
    const flowContainer = document.createElement('div');
    flowContainer.className = 'flow-container';

    // Add header with timeline labels
    const header = document.createElement('div');
    header.className = 'flow-header';
    header.innerHTML = `
      <span>Endpoint</span>
      <div class="flow-timeline-labels">
        <span>0ms</span>
        <span>${Math.round(totalRange / 2)}ms</span>
        <span>${Math.round(totalRange)}ms</span>
      </div>
      <span>Status</span>
    `;
    flowContainer.appendChild(header);

    // Render each request as a flow item
    sortedRequests.forEach(request => {
      const flowItem = createFlowItem(request, firstStart, totalRange, SLOW_THRESHOLD);
      flowContainer.appendChild(flowItem);
    });

    elements.requestList.appendChild(flowContainer);
  }

  function createFlowItem(request, firstStart, totalRange, slowThreshold) {
    const flowItem = document.createElement('div');
    flowItem.className = 'flow-item';
    flowItem.dataset.requestId = request.id;

    const startOffset = new Date(request.startTime).getTime() - firstStart;
    const leftPercent = (startOffset / totalRange) * 100;
    const widthPercent = Math.max(((request.duration || 0) / totalRange) * 100, 2); // Min 2%

    const isError = request.error || request.status >= 400 || request.status === 0;
    const isSlow = request.duration > slowThreshold;

    // Get short endpoint
    let endpoint = request.url;
    try {
      const url = new URL(request.url);
      endpoint = url.pathname;
    } catch { }
    if (endpoint.length > 18) {
      endpoint = '...' + endpoint.slice(-16);
    }

    flowItem.innerHTML = `
      <div class="flow-item-info">
        <span class="flow-item-method ${request.method}">${request.method}</span>
        <span class="flow-item-endpoint" title="${escapeHtml(request.url)}">${escapeHtml(endpoint)}</span>
      </div>
      <div class="flow-bar-container">
        <div class="flow-bar ${isError ? 'error' : 'success'} ${isSlow ? 'slow' : ''}" 
             style="left: ${leftPercent}%; width: ${widthPercent}%;">
          <span class="flow-bar-duration">${request.duration}ms</span>
        </div>
      </div>
      <span class="flow-item-status ${getStatusClass(request.status)}">${request.status || 'ERR'}</span>
    `;

    flowItem.addEventListener('click', () => {
      if (diffMode) {
        handleDiffSelection(request);
      } else {
        showRequestDetail(request);
      }
    });

    return flowItem;
  }

  // ============================================
  // ACTION GROUPING
  // ============================================

  function renderGroupedByAction() {
    // Group requests by their triggering action
    const actionGroups = new Map();
    const defaultGroup = {
      action: { type: 'pageload', label: 'Page Load', timestamp: null },
      requests: []
    };

    filteredRequests.forEach(request => {
      if (request.triggeredBy && request.triggeredBy.actionId) {
        const actionId = request.triggeredBy.actionId;
        if (!actionGroups.has(actionId)) {
          actionGroups.set(actionId, {
            action: request.triggeredBy,
            requests: []
          });
        }
        actionGroups.get(actionId).requests.push(request);
      } else {
        // Assign to default "Page Load" group
        defaultGroup.requests.push(request);
      }
    });

    // Sort action groups by timestamp (newest first)
    const sortedGroups = Array.from(actionGroups.values()).sort((a, b) => {
      return (b.action.timestamp || 0) - (a.action.timestamp || 0);
    });

    // Add default group at the end if it has requests
    if (defaultGroup.requests.length > 0) {
      sortedGroups.push(defaultGroup);
    }

    // Render action groups
    sortedGroups.forEach(group => {
      const actionElement = createActionGroup(group.action, group.requests);
      elements.requestList.appendChild(actionElement);
    });
  }

  function createActionGroup(action, requests) {
    const group = document.createElement('div');
    group.className = 'action-group';

    // Get icon based on action type
    const icons = {
      pageload: '<path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><polyline points="9 22 9 12 15 12 15 22"/>',
      click: '<circle cx="12" cy="12" r="1"/><path d="M20.2 20.2c-1.9 1.9-4.5 3.1-7.2 3.1a10 10 0 1 1 7.2-3.1z"/>',
      submit: '<path d="M22 2L11 13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/>',
    };

    const timeStr = action.timestamp ? formatTime(action.timestamp) : '';
    const actionType = action.type || 'pageload';

    // Create header
    const header = document.createElement('div');
    header.className = `action-header ${actionType}`;
    header.innerHTML = `
      <svg class="action-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <path d="M6 9l6 6 6-6"/>
      </svg>
      <svg class="action-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        ${icons[actionType] || icons.pageload}
      </svg>
      <span class="action-label">${escapeHtml(action.label || 'Page Load')}</span>
      <span class="action-time">${timeStr}</span>
      <span class="action-count">${requests.length}</span>
    `;

    // Create content
    const content = document.createElement('div');
    content.className = 'action-content';

    requests.forEach(request => {
      const card = createRequestCard(request);
      content.appendChild(card);
    });

    // Toggle collapse
    header.addEventListener('click', () => {
      header.classList.toggle('collapsed');
      content.classList.toggle('collapsed');
    });

    group.appendChild(header);
    group.appendChild(content);

    return group;
  }

  function renderGroups(groups) {
    groups.forEach((requests, groupName) => {
      const header = document.createElement('div');
      header.className = 'group-header';
      header.innerHTML = `
        <svg class="group-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <path d="M6 9l6 6 6-6"/>
        </svg>
        <span class="group-name">${escapeHtml(groupName)}</span>
        <span class="group-count">${requests.length}</span>
      `;

      const content = document.createElement('div');
      content.className = 'group-content';

      requests.forEach(request => {
        const card = createRequestCard(request);
        content.appendChild(card);
      });

      header.addEventListener('click', () => {
        header.classList.toggle('collapsed');
        content.classList.toggle('collapsed');
      });

      elements.requestList.appendChild(header);
      elements.requestList.appendChild(content);
    });
  }

  function createRequestCard(request) {
    const card = document.createElement('div');
    card.className = 'request-card';

    // Error state
    if (request.error || request.status >= 400 || request.status === 0) {
      card.classList.add('error');
    }

    // Phase 2: Performance indicators
    if (request.duration > 1000) {
      card.classList.add('slow');
    }
    if (isDuplicate(request)) {
      card.classList.add('duplicate');
    }

    // Phase 2: Diff mode
    if (diffMode) {
      card.classList.add('diff-selectable');
      if (diffRequestA && diffRequestA.id === request.id) {
        card.classList.add('diff-selected');
      }
    }

    card.dataset.requestId = request.id;

    // Shorten URL for display
    const displayUrl = shortenUrl(request.url);
    const timeStr = formatTime(request.startTime);

    // Get category badge (only show for non-api categories)
    const category = request.category || 'api';
    const categoryBadge = category !== 'api'
      ? `<span class="category-badge ${category}">${category}</span>`
      : '';

    card.innerHTML = `
      <span class="method-badge ${request.method}">${request.method}</span>
      <div class="request-info">
        <div class="request-url" title="${escapeHtml(request.url)}">${escapeHtml(displayUrl)}</div>
        <div class="request-meta">
          <span class="status-badge ${getStatusClass(request.status)}">${request.status || 'ERR'}</span>
          <span class="duration ${request.duration > 1000 ? 'slow' : ''}">${request.duration}ms</span>
          <span class="type-badge ${request.type}">${request.type}</span>
          ${categoryBadge}
          <span class="time-stamp">${timeStr}</span>
        </div>
      </div>
    `;

    card.addEventListener('click', () => {
      if (diffMode) {
        handleDiffSelection(request);
      } else {
        showRequestDetail(request);
      }
    });

    return card;
  }

  function isDuplicate(request) {
    const key = `${request.method}:${normalizeEndpoint(request.url)}`;
    const count = filteredRequests.filter(r =>
      `${r.method}:${normalizeEndpoint(r.url)}` === key
    ).length;
    return count > 1;
  }

  // ============================================
  // DETAIL PANEL
  // ============================================

  function showRequestDetail(request) {
    selectedRequest = request;

    // Update header
    elements.detailMethod.textContent = request.method;
    elements.detailMethod.className = `method-badge ${request.method}`;
    elements.detailTypeBadge.textContent = request.type;
    elements.detailTypeBadge.className = `type-badge ${request.type}`;
    elements.detailUrl.textContent = request.url;

    // Update meta
    elements.detailStatus.textContent = request.status || 'Error';
    elements.detailStatus.className = `status-badge ${getStatusClass(request.status)}`;
    elements.detailDuration.textContent = `${request.duration}ms`;
    elements.detailDuration.className = `duration-value ${request.duration > 1000 ? 'slow' : ''}`;
    elements.detailTime.textContent = formatDateTime(request.startTime);

    // Update tab contents
    elements.tabContents['request-headers'].innerHTML = formatHeaders(request.requestHeaders);
    elements.tabContents['request-body'].innerHTML = formatBody(request.requestBody);
    elements.tabContents['response-headers'].innerHTML = formatHeaders(request.responseHeaders);
    elements.tabContents['response-body'].innerHTML = formatBody(request.responseBody);

    // Phase 2: Populate replay fields
    populateReplayFields(request);

    // Phase 3: Reset AI state
    resetAIState();

    // Reset to first tab
    switchTab('request-headers');

    // Show panel
    elements.detailPanel.classList.remove('hidden');
  }

  /**
   * Resets the AI explain UI state
   */
  function resetAIState() {
    elements.aiLoading.classList.add('hidden');
    elements.aiError.classList.add('hidden');
    elements.aiResult.classList.add('hidden');
    elements.aiResultContent.innerHTML = '';
    elements.aiExplainBtn.disabled = false;
  }

  function closeDetailPanel() {
    selectedRequest = null;
    elements.detailPanel.classList.add('hidden');
    // Reset replay response
    elements.replayResponse.classList.add('hidden');
  }

  function switchTab(tabId) {
    // Update tab buttons
    elements.tabs.forEach(tab => {
      tab.classList.toggle('active', tab.dataset.tab === tabId);
    });

    // Update tab contents
    document.querySelectorAll('.detail-content .tab-content').forEach(content => {
      content.classList.toggle('active', content.id === tabId);
    });
  }

  // ============================================
  // PHASE 2: REPLAY
  // ============================================

  function populateReplayFields(request) {
    // Headers as JSON
    try {
      elements.replayHeaders.value = JSON.stringify(request.requestHeaders || {}, null, 2);
    } catch {
      elements.replayHeaders.value = '{}';
    }

    // Body
    elements.replayBody.value = request.requestBody || '';

    // Reset response
    elements.replayResponse.classList.add('hidden');
  }

  async function sendReplay() {
    if (!selectedRequest) return;

    const startTime = Date.now();
    elements.replaySend.disabled = true;
    elements.replaySend.classList.add('loading');

    try {
      // Parse headers
      let headers = {};
      try {
        headers = JSON.parse(elements.replayHeaders.value);
      } catch (e) {
        alert('Invalid JSON in headers field');
        return;
      }

      // Build fetch options
      const options = {
        method: selectedRequest.method,
        headers: headers,
      };

      // Add body for non-GET/HEAD requests
      if (!['GET', 'HEAD'].includes(selectedRequest.method)) {
        const body = elements.replayBody.value;
        if (body) {
          options.body = body;
        }
      }

      // Send request
      const response = await fetch(selectedRequest.url, options);
      const duration = Date.now() - startTime;

      // Read response
      let responseBody = '';
      try {
        responseBody = await response.text();
      } catch {
        responseBody = '[Unable to read response]';
      }

      // Update UI
      elements.replayResponseStatus.textContent = response.status;
      elements.replayResponseStatus.className = `status-badge ${getStatusClass(response.status)}`;
      elements.replayResponseTime.textContent = `${duration}ms`;
      elements.replayResponseBody.innerHTML = formatBody(responseBody);
      elements.replayResponse.classList.remove('hidden');

    } catch (error) {
      elements.replayResponseStatus.textContent = 'Error';
      elements.replayResponseStatus.className = 'status-badge error';
      elements.replayResponseTime.textContent = '0ms';
      elements.replayResponseBody.innerHTML = `<span class="json-null">${escapeHtml(error.message)}</span>`;
      elements.replayResponse.classList.remove('hidden');
    } finally {
      elements.replaySend.disabled = false;
      elements.replaySend.classList.remove('loading');
    }
  }

  // ============================================
  // PHASE 3: AI EXPLAIN
  // ============================================

  /**
   * Sanitizes request data before sending to AI.
   * Removes sensitive information like auth headers, tokens, and credentials.
   */
  function sanitizeForAI(request) {
    // Extract path only (no domain, no sensitive query params)
    let endpoint = '/';
    try {
      const url = new URL(request.url);
      // Keep path, remove sensitive query params
      const safeParams = new URLSearchParams();
      url.searchParams.forEach((value, key) => {
        const lowerKey = key.toLowerCase();
        // Skip sensitive params
        if (lowerKey.includes('token') ||
          lowerKey.includes('key') ||
          lowerKey.includes('secret') ||
          lowerKey.includes('password') ||
          lowerKey.includes('auth') ||
          lowerKey.includes('session') ||
          lowerKey.includes('credential')) {
          safeParams.set(key, '[REDACTED]');
        } else {
          safeParams.set(key, value);
        }
      });
      endpoint = url.pathname + (safeParams.toString() ? '?' + safeParams.toString() : '');
    } catch {
      endpoint = request.url.split('?')[0] || '/';
    }

    // Sanitize headers - remove sensitive ones
    const sensitiveHeaders = [
      'authorization', 'cookie', 'set-cookie', 'x-api-key',
      'x-auth-token', 'x-access-token', 'x-csrf-token',
      'x-session-id', 'api-key', 'bearer'
    ];

    const safeHeaders = {};
    if (request.requestHeaders) {
      Object.entries(request.requestHeaders).forEach(([key, value]) => {
        const lowerKey = key.toLowerCase();
        if (sensitiveHeaders.some(h => lowerKey.includes(h))) {
          safeHeaders[key] = '[REDACTED]';
        } else {
          safeHeaders[key] = value;
        }
      });
    }

    // Truncate bodies to 5KB and mask tokens
    const MAX_BODY_SIZE = 5120;

    function truncateAndMask(body) {
      if (!body) return null;
      let text = body;
      if (text.length > MAX_BODY_SIZE) {
        text = text.substring(0, MAX_BODY_SIZE) + '\n[TRUNCATED]';
      }
      // Mask potential tokens/secrets in body
      text = text.replace(/(["\']?(?:token|key|secret|password|auth|credential|session)["\']?\s*[:=]\s*["\']?)([^"\'}\s,]+)/gi, '$1[REDACTED]');
      return text;
    }

    return {
      method: request.method,
      endpoint: endpoint,
      status: request.status,
      statusText: request.statusText,
      duration: request.duration,
      requestHeaders: safeHeaders,
      requestBody: truncateAndMask(request.requestBody),
      responseBody: truncateAndMask(request.responseBody),
    };
  }

  /**
   * Builds the prompt for Gemini API
   */
  function buildAIPrompt(sanitizedRequest) {
    return `You are an API expert. Analyze this HTTP API request and provide a clear, helpful explanation.

## API Request Details

- **Method**: ${sanitizedRequest.method}
- **Endpoint**: ${sanitizedRequest.endpoint}
- **Status**: ${sanitizedRequest.status} ${sanitizedRequest.statusText || ''}
- **Response Time**: ${sanitizedRequest.duration}ms

### Request Headers
\`\`\`json
${JSON.stringify(sanitizedRequest.requestHeaders, null, 2)}
\`\`\`

${sanitizedRequest.requestBody ? `### Request Body
\`\`\`
${sanitizedRequest.requestBody}
\`\`\`` : '### Request Body\nNo request body'}

${sanitizedRequest.responseBody ? `### Response Body
\`\`\`
${sanitizedRequest.responseBody}
\`\`\`` : '### Response Body\nNo response body'}

---

Please provide a concise analysis covering:

1. **What This API Does**: Explain the purpose of this endpoint based on the path, method, and data.

2. **Why It Exists**: What frontend feature or user action likely triggered this request?

3. **How Frontend Uses It**: How might a web app use this data? What UI would display this?

4. **Performance Notes**: Is ${sanitizedRequest.duration}ms response time reasonable? Any concerns?

5. **Security Notes**: Any obvious security considerations based on the visible data patterns?

Keep the explanation practical and developer-friendly. Use bullet points where helpful.`;
  }

  /**
   * Calls Google Gemini API with the prompt
   */
  async function callGeminiAPI(prompt) {
    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${GEMINI_API_KEY}`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          contents: [{
            parts: [{ text: prompt }]
          }],
          generationConfig: {
            temperature: 0.7,
            maxOutputTokens: 1024,
          }
        })
      }
    );

    if (!response.ok) {
      const error = await response.text();
      throw new Error(`Gemini API error: ${response.status} - ${error}`);
    }

    const data = await response.json();

    if (!data.candidates || !data.candidates[0]?.content?.parts?.[0]?.text) {
      throw new Error('Invalid response from Gemini API');
    }

    return data.candidates[0].content.parts[0].text;
  }

  /**
   * Renders AI response with basic markdown-like formatting
   */
  function renderAIResponse(text) {
    // Escape HTML first
    let html = escapeHtml(text);

    // Convert markdown-like syntax to HTML
    // Headers (## and ###)
    html = html.replace(/^### (.+)$/gm, '<h3>$1</h3>');
    html = html.replace(/^## (.+)$/gm, '<h3>$1</h3>');

    // Bold (**text**)
    html = html.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');

    // Italic (*text*)
    html = html.replace(/\*([^*]+)\*/g, '<em>$1</em>');

    // Inline code (`code`)
    html = html.replace(/`([^`]+)`/g, '<code>$1</code>');

    // Bullet points (- item)
    html = html.replace(/^- (.+)$/gm, '<li>$1</li>');
    html = html.replace(/(<li>.*<\/li>\n?)+/g, '<ul>$&</ul>');

    // Numbered lists (1. item)
    html = html.replace(/^\d+\. (.+)$/gm, '<li>$1</li>');

    // Paragraphs (double newlines)
    html = html.replace(/\n\n/g, '</p><p>');
    html = '<p>' + html + '</p>';

    // Clean up empty paragraphs
    html = html.replace(/<p>\s*<\/p>/g, '');
    html = html.replace(/<p>\s*<(h3|ul|li)/g, '<$1');
    html = html.replace(/<\/(h3|ul|li)>\s*<\/p>/g, '</$1>');

    return html;
  }

  /**
   * Main function to explain API with AI
   */
  async function explainWithAI() {
    if (!selectedRequest) return;

    // Reset UI state
    elements.aiLoading.classList.remove('hidden');
    elements.aiError.classList.add('hidden');
    elements.aiResult.classList.add('hidden');
    elements.aiExplainBtn.disabled = true;

    try {
      // Sanitize request data
      const sanitized = sanitizeForAI(selectedRequest);

      // Build prompt
      const prompt = buildAIPrompt(sanitized);

      // Call Gemini
      const response = await callGeminiAPI(prompt);

      // Render response
      elements.aiResultContent.innerHTML = renderAIResponse(response);
      elements.aiResult.classList.remove('hidden');

    } catch (error) {
      console.error('AI Explain error:', error);
      elements.aiErrorMessage.textContent = error.message || 'Failed to get explanation';
      elements.aiError.classList.remove('hidden');
    } finally {
      elements.aiLoading.classList.add('hidden');
      elements.aiExplainBtn.disabled = false;
    }
  }

  // ============================================
  // PHASE 2: DIFF MODE
  // ============================================

  function toggleDiffMode() {
    diffMode = !diffMode;
    diffRequestA = null;
    diffRequestB = null;

    elements.diffModeBtn.classList.toggle('active', diffMode);
    elements.diffBanner.classList.toggle('hidden', !diffMode);
    elements.diffStatus.textContent = 'Select first request to compare';

    renderRequestList();
  }

  function cancelDiffMode() {
    diffMode = false;
    diffRequestA = null;
    diffRequestB = null;

    elements.diffModeBtn.classList.remove('active');
    elements.diffBanner.classList.add('hidden');
    elements.diffPanel.classList.add('hidden');

    renderRequestList();
  }

  function closeDiffPanel() {
    elements.diffPanel.classList.add('hidden');
    cancelDiffMode();
  }

  function handleDiffSelection(request) {
    if (!diffRequestA) {
      // First selection
      diffRequestA = request;
      elements.diffStatus.textContent = `Selected: ${shortenUrl(request.url)} - Now select second request`;
      renderRequestList();
    } else if (diffRequestA.id === request.id) {
      // Clicked same request, deselect
      diffRequestA = null;
      elements.diffStatus.textContent = 'Select first request to compare';
      renderRequestList();
    } else {
      // Second selection - validate
      if (!canCompare(diffRequestA, request)) {
        alert('Can only compare requests with same method and endpoint pattern');
        return;
      }

      diffRequestB = request;
      showDiffPanel();
    }
  }

  function canCompare(a, b) {
    return a.method === b.method &&
      normalizeEndpoint(a.url) === normalizeEndpoint(b.url);
  }

  function showDiffPanel() {
    elements.diffMethod.textContent = diffRequestA.method;
    elements.diffMethod.className = `method-badge ${diffRequestA.method}`;
    elements.diffTimeA.textContent = formatDateTime(diffRequestA.startTime);
    elements.diffTimeB.textContent = formatDateTime(diffRequestB.startTime);

    // Compute diff
    const diffHtml = computeJsonDiff(diffRequestA.responseBody, diffRequestB.responseBody);
    elements.diffBody.innerHTML = diffHtml;

    elements.diffPanel.classList.remove('hidden');
  }

  function computeJsonDiff(bodyA, bodyB) {
    let objA, objB;

    try {
      objA = JSON.parse(bodyA || '{}');
    } catch {
      return `<div class="diff-line removed">- Unable to parse response A as JSON</div>`;
    }

    try {
      objB = JSON.parse(bodyB || '{}');
    } catch {
      return `<div class="diff-line added">+ Unable to parse response B as JSON</div>`;
    }

    const diff = diffObjects(objA, objB);

    if (diff.length === 0) {
      return '<span class="empty-content">No differences found</span>';
    }

    return diff.map(d => {
      const escaped = escapeHtml(`${d.path}: ${JSON.stringify(d.value)}`);
      switch (d.type) {
        case 'added':
          return `<div class="diff-line added">+ ${escaped}</div>`;
        case 'removed':
          return `<div class="diff-line removed">- ${escaped}</div>`;
        case 'modified':
          return `<div class="diff-line modified">~ ${escapeHtml(d.path)}: ${escapeHtml(JSON.stringify(d.oldValue))} → ${escapeHtml(JSON.stringify(d.newValue))}</div>`;
        default:
          return '';
      }
    }).join('');
  }

  function diffObjects(objA, objB, path = '') {
    const diffs = [];
    const allKeys = new Set([...Object.keys(objA), ...Object.keys(objB)]);

    for (const key of allKeys) {
      const currentPath = path ? `${path}.${key}` : key;
      const inA = key in objA;
      const inB = key in objB;

      if (inA && !inB) {
        diffs.push({ type: 'removed', path: currentPath, value: objA[key] });
      } else if (!inA && inB) {
        diffs.push({ type: 'added', path: currentPath, value: objB[key] });
      } else {
        const valA = objA[key];
        const valB = objB[key];

        if (typeof valA === 'object' && valA !== null &&
          typeof valB === 'object' && valB !== null &&
          !Array.isArray(valA) && !Array.isArray(valB)) {
          // Recurse for nested objects
          diffs.push(...diffObjects(valA, valB, currentPath));
        } else if (JSON.stringify(valA) !== JSON.stringify(valB)) {
          diffs.push({ type: 'modified', path: currentPath, oldValue: valA, newValue: valB });
        }
      }
    }

    return diffs;
  }

  // ============================================
  // URL HELPERS
  // ============================================

  function getDomain(url) {
    try {
      const parsed = new URL(url);
      return parsed.hostname;
    } catch {
      return 'unknown';
    }
  }

  function normalizeEndpoint(url) {
    try {
      const parsed = new URL(url);
      // Replace UUIDs and numeric IDs with placeholders
      const path = parsed.pathname
        .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, ':uuid')
        .replace(/\/\d+(?=\/|$)/g, '/:id');
      return `${parsed.hostname}${path}`;
    } catch {
      return url;
    }
  }

  function shortenUrl(url) {
    try {
      const parsed = new URL(url);
      let path = parsed.pathname + parsed.search;

      // Truncate long paths
      if (path.length > 60) {
        path = path.substring(0, 57) + '...';
      }

      return path || '/';
    } catch {
      // If URL parsing fails, just truncate
      if (url.length > 60) {
        return url.substring(0, 57) + '...';
      }
      return url;
    }
  }

  // ============================================
  // FORMATTING HELPERS
  // ============================================

  function formatTime(isoString) {
    try {
      const date = new Date(isoString);
      return date.toLocaleTimeString('en-US', {
        hour12: false,
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit'
      });
    } catch {
      return '--:--:--';
    }
  }

  function formatDateTime(isoString) {
    try {
      const date = new Date(isoString);
      return date.toLocaleString('en-US', {
        hour12: false,
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit'
      });
    } catch {
      return 'Unknown';
    }
  }

  function getStatusClass(status) {
    if (!status || status === 0) return 'error';
    if (status >= 200 && status < 300) return 'success';
    if (status >= 300 && status < 400) return 'redirect';
    if (status >= 400 && status < 500) return 'client-error';
    if (status >= 500) return 'server-error';
    return '';
  }

  function formatHeaders(headers) {
    if (!headers || Object.keys(headers).length === 0) {
      return '<span class="empty-content">No headers</span>';
    }

    return Object.entries(headers)
      .map(([key, value]) => `<span class="json-key">${escapeHtml(key)}</span>: ${escapeHtml(value)}`)
      .join('\n');
  }

  function formatBody(body) {
    if (!body) {
      return '<span class="empty-content">No body</span>';
    }

    // Try to parse and pretty-print JSON
    try {
      const parsed = JSON.parse(body);
      return syntaxHighlightJson(JSON.stringify(parsed, null, 2));
    } catch {
      // Not JSON, return as-is
      return escapeHtml(body);
    }
  }

  function syntaxHighlightJson(json) {
    // Escape HTML first
    json = escapeHtml(json);

    // Apply syntax highlighting
    return json.replace(
      /("(\\u[a-zA-Z0-9]{4}|\\[^u]|[^\\"])*"(\s*:)?|\b(true|false|null)\b|-?\d+(?:\.\d*)?(?:[eE][+\-]?\d+)?)/g,
      (match) => {
        let cls = 'json-number';
        if (/^"/.test(match)) {
          if (/:$/.test(match)) {
            cls = 'json-key';
          } else {
            cls = 'json-string';
          }
        } else if (/true|false/.test(match)) {
          cls = 'json-boolean';
        } else if (/null/.test(match)) {
          cls = 'json-null';
        }
        return `<span class="${cls}">${match}</span>`;
      }
    );
  }

  function escapeHtml(str) {
    if (typeof str !== 'string') return '';
    const div = document.createElement('div');
    div.textContent = str;
    return div.innerHTML;
  }

  // ============================================
  // UTILITIES
  // ============================================

  function debounce(fn, delay) {
    let timeoutId;
    return function (...args) {
      clearTimeout(timeoutId);
      timeoutId = setTimeout(() => fn.apply(this, args), delay);
    };
  }

  // ============================================
  // START
  // ============================================

  init();
})();
