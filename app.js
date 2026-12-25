import { initializeApp } from "https://www.gstatic.com/firebasejs/11.6.0/firebase-app.js";
    import { getDatabase, ref, set, get, onValue } from "https://www.gstatic.com/firebasejs/11.6.0/firebase-database.js";
    import { getAuth, signInAnonymously } from "https://www.gstatic.com/firebasejs/11.6.0/firebase-auth.js";

    const firebaseConfig = {
      apiKey: "AIzaSyBc5bYdXgl6oopZaK3RbGAEM1p9FOf-fOY",
      authDomain: "abo-samra-b8190.firebaseapp.com",
      databaseURL: "https://abo-samra-b8190-default-rtdb.firebaseio.com",
      projectId: "abo-samra-b8190",
      storageBucket: "abo-samra-b8190.firebasestorage.app",
      messagingSenderId: "990669997785",
      appId: "1:990669997785:web:9e0cd67edec6f18b7d20c8",
      measurementId: "G-8XE2RLETV6"
    };

    const fbApp = initializeApp(firebaseConfig);
    const db = getDatabase(fbApp);
    const auth = getAuth(fbApp);

    // ==================== نظام الحماية والتشفير العالمي ====================
    // لا يتم تخزين اسم المستخدم أو كلمة المرور كنص صريح؛ فقط بصمة SHA-256 المملحة
    const AUTH_SALT = "abo_samra_pro_2026_vault";
    const EXPECTED_HASH = "a73637a4fd563f68996b1ef1b0e53b04a67423839a524aad283ae44f968097b5";
    const SESSION_KEY = "pro_vault_session_token_v1";
    const LOCKOUT_KEY = "pro_vault_lockout_v1";

    let cryptoKey = null;
    let vaultId = null;
    let isAuthenticated = false;
    let failedAttempts = 0;
    let lockoutUntil = 0;

    async function sha256Hex(str) {
      const buf = new TextEncoder().encode(str);
      const hashBuf = await crypto.subtle.digest("SHA-256", buf);
      return Array.from(new Uint8Array(hashBuf))
        .map(b => b.toString(16).padStart(2, "0"))
        .join("");
    }

    // اشتقاق مفتاح تشفير AES-GCM 256-bit من بيانات الدخول لتشفير البيانات السحابية
    async function deriveEncryptionKey(user, pass) {
      const enc = new TextEncoder();
      const keyMaterial = await crypto.subtle.importKey(
        "raw",
        enc.encode(`${AUTH_SALT}:${user}:${pass}`),
        { name: "PBKDF2" },
        false,
        ["deriveKey"]
      );
      return crypto.subtle.deriveKey(
        {
          name: "PBKDF2",
          salt: enc.encode("abo_samra_aes_salt_2026"),
          iterations: 120000,
          hash: "SHA-256"
        },
        keyMaterial,
        { name: "AES-GCM", length: 256 },
        false,
        ["encrypt", "decrypt"]
      );
    }

    async function encryptPayload(obj) {
      if (!cryptoKey) return JSON.stringify(obj);
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const encoded = new TextEncoder().encode(JSON.stringify(obj));
      const cipher = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, cryptoKey, encoded);
      const ivB64 = btoa(String.fromCharCode(...iv));
      const dataB64 = btoa(String.fromCharCode(...new Uint8Array(cipher)));
      return JSON.stringify({ enc: true, iv: ivB64, data: dataB64 });
    }

    async function decryptPayload(rawStr) {
      if (!rawStr) return null;
      const parsed = typeof rawStr === "string" ? JSON.parse(rawStr) : rawStr;
      if (!parsed || !parsed.enc) return parsed;
      if (!cryptoKey) return null;
      const iv = Uint8Array.from(atob(parsed.iv), c => c.charCodeAt(0));
      const data = Uint8Array.from(atob(parsed.data), c => c.charCodeAt(0));
      const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, cryptoKey, data);
      return JSON.parse(new TextDecoder().decode(plain));
    }

    // ==================== ثوابت وحالة التطبيق ====================
    const STORAGE_KEYS = {
      EXPENSES_BY_DATE: 'pro_expense_system_daily_v1',
      BARCODES: 'pro_expense_system_barcodes_v1',
      THEME: 'pro_expense_system_theme_v1',
      UPDATED_AT: 'pro_expense_system_updated_v1'
    };

    const CATEGORIES = {
      wallet: {
        key: 'wallet',
        label: 'محفظة',
        fullTitle: 'مصاريف المحفظة الإلكترونية',
        desc: 'تسجيل التحويلات والمدفوعات عبر المحافظ الإلكترونية (فودافون كاش، أورانج، اتصالات...)',
        placeholderTitle: 'مثال: تحويل مصاريف تشغيل / سداد فاتورة',
        color: 'var(--color-wallet)'
      },
      instapay: {
        key: 'instapay',
        label: 'إنستا باي',
        fullTitle: 'مصاريف إنستا باي (InstaPay)',
        desc: 'تسجيل التحويلات البنكية اللحظية عبر تطبيق إنستا باي',
        placeholderTitle: 'مثال: تحويل بنكي / دفعة مستحقات',
        color: 'var(--color-instapay)'
      },
      fawry: {
        key: 'fawry',
        label: 'فوري',
        fullTitle: 'مصاريف فوري (Fawry)',
        desc: 'تسجيل مدفوعات ماكينة فوري، شحن الرصيد، والفواتير',
        placeholderTitle: 'مثال: فاتورة كهرباء / شحن كارت / إنترنت',
        color: 'var(--color-fawry)'
      },
      merchants: {
        key: 'merchants',
        label: 'التجار',
        fullTitle: 'مصاريف وحسابات التجار',
        desc: 'تسجيل المشتريات والدفعات المسددة للتجار والموردين مع حفظ اسم التاجر',
        placeholderTitle: 'مثال: فاتورة بضاعة / دفعة تحت الحساب',
        color: 'var(--color-merchants)',
        hasMerchant: true
      }
    };

    let state = {
      selectedDate: getTodayISO(),
      expensesByDate: loadJSON(STORAGE_KEYS.EXPENSES_BY_DATE, {}),
      barcodes: loadJSON(STORAGE_KEYS.BARCODES, []),
      updatedAt: Number(localStorage.getItem(STORAGE_KEYS.UPDATED_AT) || 0)
    };

    let isApplyingRemote = false;

    function getTodayISO() {
      const now = new Date();
      const offset = now.getTimezoneOffset() * 60000;
      return new Date(now.getTime() - offset).toISOString().split('T')[0];
    }

    function shiftDateISO(isoDate, daysDelta) {
      const [y, m, d] = isoDate.split('-').map(Number);
      const dt = new Date(y, m - 1, d + daysDelta);
      const yy = dt.getFullYear();
      const mm = String(dt.getMonth() + 1).padStart(2, '0');
      const dd = String(dt.getDate()).padStart(2, '0');
      return `${yy}-${mm}-${dd}`;
    }

    function formatArabicDate(isoDate) {
      const [y, m, d] = isoDate.split('-').map(Number);
      const dt = new Date(y, m - 1, d);
      const formatted = dt.toLocaleDateString('ar-EG', {
        weekday: 'long',
        year: 'numeric',
        month: 'long',
        day: 'numeric'
      });
      return isoDate === getTodayISO() ? `${formatted} (اليوم)` : formatted;
    }

    function formatMoney(num) {
      return Number(num || 0).toLocaleString('ar-EG', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2
      }) + ' ج.م';
    }

    function loadJSON(key, fallback) {
      try {
        const raw = localStorage.getItem(key);
        return raw ? JSON.parse(raw) : fallback;
      } catch (e) {
        return fallback;
      }
    }

    function safeSetItem(key, value) {
      try {
        localStorage.setItem(key, value);
      } catch (_) {}
    }

    function setCloudStatus(status, text) {
      const badge = document.getElementById('cloudStatusBadge');
      const label = document.getElementById('cloudStatusText');
      if (!badge || !label) return;
      badge.className = 'cloud-status ' + status;
      label.textContent = text;
    }

    // ==================== المزامنة مع Firebase Realtime Database ====================
    async function pushToCloud(silent = true) {
      if (!isAuthenticated || !vaultId || isApplyingRemote) return;
      try {
        setCloudStatus('', 'جاري المزامنة...');
        const payload = {
          expensesByDate: state.expensesByDate,
          barcodes: state.barcodes,
          updatedAt: state.updatedAt
        };
        const encrypted = await encryptPayload(payload);
        const vaultRef = ref(db, `vaults/${vaultId}`);
        await set(vaultRef, {
          cipher: encrypted,
          updatedAt: state.updatedAt
        });
        setCloudStatus('online', 'متزامن سحابياً');
        if (!silent) showToast('تمت مزامنة البيانات مع السحابة بنجاح');
      } catch (err) {
        console.error('Cloud push error:', err);
        setCloudStatus('offline', 'محفوظ محلياً (غير متصل)');
        if (!silent) showToast('تعذر الاتصال بالسحابة حالياً، البيانات محفوظة محلياً');
      }
    }

    async function initCloudSync() {
      if (!vaultId) return;
      try {
        // محاولة تسجيل الدخول المجهول في Firebase إذا كان مفعلاً لزيادة الأمان
        try { await signInAnonymously(auth); } catch (_) {}

        const vaultRef = ref(db, `vaults/${vaultId}`);
        const snap = await get(vaultRef);

        if (snap.exists()) {
          const val = snap.val();
          const remoteData = await decryptPayload(val.cipher);
          if (remoteData) {
            const remoteTime = Number(remoteData.updatedAt || val.updatedAt || 0);
            const hasLocalData = Object.keys(state.expensesByDate).length > 0 || state.barcodes.length > 0;

            if (remoteTime >= state.updatedAt || !hasLocalData) {
              isApplyingRemote = true;
              state.expensesByDate = remoteData.expensesByDate || {};
              state.barcodes = Array.isArray(remoteData.barcodes) ? remoteData.barcodes : [];
              state.updatedAt = remoteTime;
              safeSetItem(STORAGE_KEYS.EXPENSES_BY_DATE, JSON.stringify(state.expensesByDate));
              safeSetItem(STORAGE_KEYS.BARCODES, JSON.stringify(state.barcodes));
              safeSetItem(STORAGE_KEYS.UPDATED_AT, String(state.updatedAt));
              renderAll();
              renderBarcodeTable();
              isApplyingRemote = false;
            } else if (hasLocalData && state.updatedAt > remoteTime) {
              await pushToCloud(true);
            }
          }
        } else {
          // أول مرة: رفع البيانات المحلية الحالية إلى السحابة
          state.updatedAt = Date.now();
          safeSetItem(STORAGE_KEYS.UPDATED_AT, String(state.updatedAt));
          await pushToCloud(true);
        }

        // الاستماع للتحديثات الفورية من الأجهزة الأخرى
        onValue(vaultRef, async (snapshot) => {
          if (!snapshot.exists() || !isAuthenticated) return;
          const val = snapshot.val();
          const remoteTime = Number(val.updatedAt || 0);
          if (remoteTime > state.updatedAt) {
            const remoteData = await decryptPayload(val.cipher);
            if (remoteData) {
              isApplyingRemote = true;
              state.expensesByDate = remoteData.expensesByDate || {};
              state.barcodes = Array.isArray(remoteData.barcodes) ? remoteData.barcodes : [];
              state.updatedAt = remoteTime;
              safeSetItem(STORAGE_KEYS.EXPENSES_BY_DATE, JSON.stringify(state.expensesByDate));
              safeSetItem(STORAGE_KEYS.BARCODES, JSON.stringify(state.barcodes));
              safeSetItem(STORAGE_KEYS.UPDATED_AT, String(state.updatedAt));
              renderAll();
              renderBarcodeTable();
              isApplyingRemote = false;
              setCloudStatus('online', 'متزامن سحابياً');
            }
          }
        });

        setCloudStatus('online', 'متزامن سحابياً');
      } catch (err) {
        console.error('Cloud init error:', err);
        setCloudStatus('offline', 'وضع محلي (تحقق من قواعد Firebase)');
      }
    }

    function saveExpenses() {
      state.updatedAt = Date.now();
      safeSetItem(STORAGE_KEYS.EXPENSES_BY_DATE, JSON.stringify(state.expensesByDate));
      safeSetItem(STORAGE_KEYS.UPDATED_AT, String(state.updatedAt));
      pushToCloud(true);
    }

    function saveBarcodes() {
      state.updatedAt = Date.now();
      safeSetItem(STORAGE_KEYS.BARCODES, JSON.stringify(state.barcodes));
      safeSetItem(STORAGE_KEYS.UPDATED_AT, String(state.updatedAt));
      pushToCloud(true);
    }

    function getDayExpenses(date = state.selectedDate) {
      return state.expensesByDate[date] || [];
    }

    function showToast(message) {
      const container = document.getElementById('toastContainer');
      const el = document.createElement('div');
      el.className = 'toast';
      el.textContent = message;
      container.appendChild(el);
      setTimeout(() => {
        el.style.opacity = '0';
        setTimeout(() => el.remove(), 250);
      }, 2600);
    }

    // ==================== إدارة تسجيل الدخول والقفل ====================
    function initAuthGate() {
      const overlay = document.getElementById('authOverlay');
      const form = document.getElementById('loginForm');
      const userInput = document.getElementById('loginUser');
      const passInput = document.getElementById('loginPass');
      const errBox = document.getElementById('authErrorBox');
      const submitBtn = document.getElementById('loginSubmitBtn');

      // إظهار / إخفاء كلمة المرور
      document.getElementById('togglePassBtn').addEventListener('click', () => {
        passInput.type = passInput.type === 'password' ? 'text' : 'password';
      });

      // زر القفل الفوري
      document.getElementById('lockAppBtn').addEventListener('click', () => {
        isAuthenticated = false;
        cryptoKey = null;
        sessionStorage.removeItem(SESSION_KEY);
        userInput.value = '';
        passInput.value = '';
        errBox.classList.remove('show');
        overlay.classList.remove('hidden');
        userInput.focus();
        showToast('تم قفل البرنامج بنجاح');
      });

      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const now = Date.now();
        if (now < lockoutUntil) {
          const secs = Math.ceil((lockoutUntil - now) / 1000);
          errBox.textContent = `تم إيقاف المحاولات مؤقتاً للحماية. انتظر ${secs} ثانية.`;
          errBox.classList.add('show');
          return;
        }

        const u = userInput.value.trim();
        const p = passInput.value.trim();
        submitBtn.disabled = true;
        submitBtn.textContent = 'جاري التحقق والتشفير...';

        try {
          const computedHash = await sha256Hex(`${AUTH_SALT}:${u}:${p}`);
          if (computedHash === EXPECTED_HASH) {
            failedAttempts = 0;
            cryptoKey = await deriveEncryptionKey(u, p);
            vaultId = await sha256Hex(`vault_node:${computedHash}`);
            isAuthenticated = true;

            errBox.classList.remove('show');
            overlay.classList.add('hidden');
            passInput.value = '';
            showToast('مرحباً بك! تم فتح الخزنة السحابية');
            await initCloudSync();
          } else {
            failedAttempts += 1;
            if (failedAttempts >= 5) {
              lockoutUntil = Date.now() + 30000;
              errBox.textContent = 'تجاوزت الحد المسموح (5 محاولات). تم القفل لمدة 30 ثانية.';
            } else {
              errBox.textContent = `بيانات الدخول غير صحيحة (محاولة ${failedAttempts} من 5)`;
            }
            errBox.classList.add('show');
            passInput.value = '';
            passInput.focus();
          }
        } catch (err) {
          errBox.textContent = 'حدث خطأ أثناء التحقق، حاول مرة أخرى.';
          errBox.classList.add('show');
        } finally {
          submitBtn.disabled = false;
          submitBtn.textContent = 'دخول إلى النظام';
        }
      });
    }

    // ==================== تهيئة واجهة التطبيق ====================
    function bootApp() {
      const steps = [
        initAuthGate,
        initTheme,
        initDateControls,
        initNavigation,
        buildCategoryPages,
        initBarcodeSection,
        initSummaryFilters,
        initEditModal,
        initBackupAndHelp,
        renderAll
      ];
      for (const fn of steps) {
        try { fn(); } catch (err) { console.error(fn.name, err); }
      }
    }

    function initTheme() {
      let saved = 'light';
      try { saved = localStorage.getItem(STORAGE_KEYS.THEME) || 'light'; } catch (_) {}
      document.documentElement.setAttribute('data-theme', saved);

      document.getElementById('themeToggle').addEventListener('click', () => {
        const current = document.documentElement.getAttribute('data-theme');
        const next = current === 'dark' ? 'light' : 'dark';
        document.documentElement.setAttribute('data-theme', next);
        safeSetItem(STORAGE_KEYS.THEME, next);
      });
    }

    function initDateControls() {
      const dateInput = document.getElementById('selectedDate');
      dateInput.value = state.selectedDate;

      const updateDate = (newDate) => {
        if (!newDate) return;
        state.selectedDate = newDate;
        dateInput.value = newDate;
        renderAll();
      };

      dateInput.addEventListener('change', (e) => updateDate(e.target.value));
      document.getElementById('prevDayBtn').addEventListener('click', () => updateDate(shiftDateISO(state.selectedDate, -1)));
      document.getElementById('nextDayBtn').addEventListener('click', () => updateDate(shiftDateISO(state.selectedDate, 1)));
      document.getElementById('todayBtn').addEventListener('click', () => updateDate(getTodayISO()));
    }

    function initNavigation() {
      const tabs = document.querySelectorAll('.nav-tab');
      tabs.forEach(tab => {
        tab.addEventListener('click', () => switchPage(tab.dataset.page));
      });

      document.querySelectorAll('.kpi-card[data-goto]').forEach(card => {
        card.addEventListener('click', () => switchPage(card.dataset.goto));
      });
    }

    function switchPage(pageKey) {
      document.querySelectorAll('.nav-tab').forEach(t => {
        const active = t.dataset.page === pageKey;
        t.classList.toggle('active', active);
        t.setAttribute('aria-selected', active);
      });
      document.querySelectorAll('.page').forEach(p => {
        p.classList.toggle('active', p.id === `page-${pageKey}`);
      });
    }

    function buildCategoryPages() {
      document.querySelectorAll('.category-layout').forEach(container => {
        const catKey = container.dataset.category;
        const cfg = CATEGORIES[catKey];

        container.innerHTML = `
          <div class="section-header">
            <div>
              <h2>${cfg.fullTitle}</h2>
              <p class="muted">${cfg.desc}</p>
            </div>
            <div class="kpi-card" style="padding: 10px 18px; cursor: default;">
              <span class="muted">إجمالي ${cfg.label} لليوم: </span>
              <strong id="cat-total-${catKey}" style="font-size: 1.15rem; color: ${cfg.color};">0.00 ج.م</strong>
            </div>
          </div>

          <div class="grid-two-col">
            <div class="card">
              <h3>إضافة مصروف جديد (${cfg.label})</h3>
              <form class="styled-form category-form" data-category="${catKey}">
                ${cfg.hasMerchant ? `
                  <div class="form-group">
                    <label for="merchant-${catKey}">اسم التاجر <span class="req">*</span></label>
                    <input type="text" id="merchant-${catKey}" list="merchants-datalist" class="form-control" placeholder="اكتب اسم التاجر أو اختر من القائمة..." required />
                    <datalist id="merchants-datalist"></datalist>
                  </div>
                ` : ''}

                <div class="form-group">
                  <label for="title-${catKey}">البيان / تفاصيل المصروف <span class="req">*</span></label>
                  <input type="text" id="title-${catKey}" class="form-control" placeholder="${cfg.placeholderTitle}" required />
                </div>

                <div class="form-group">
                  <label for="amount-${catKey}">المبلغ (ج.م) <span class="req">*</span></label>
                  <input type="number" step="0.01" min="0.01" id="amount-${catKey}" class="form-control" placeholder="0.00" required />
                </div>

                <div class="form-group">
                  <label for="notes-${catKey}">ملاحظات إضافية (اختياري)</label>
                  <input type="text" id="notes-${catKey}" class="form-control" placeholder="رقم مرجعي، رقم فاتورة، ملاحظة..." />
                </div>

                <button type="submit" class="btn btn-primary btn-block">
                  + تسجيل في ${cfg.label}
                </button>
              </form>
            </div>

            <div class="card">
              <div class="table-toolbar">
                <h3>سجل ${cfg.label} في هذا اليوم</h3>
                <span class="muted" id="cat-count-${catKey}">0 عملية</span>
              </div>
              <div class="table-responsive">
                <table class="data-table">
                  <thead>
                    <tr>
                      <th>#</th>
                      ${cfg.hasMerchant ? '<th>اسم التاجر</th>' : ''}
                      <th>البيان</th>
                      <th>المبلغ</th>
                      <th>الوقت</th>
                      <th>ملاحظات</th>
                      <th>إجراءات</th>
                    </tr>
                  </thead>
                  <tbody id="tbody-${catKey}"></tbody>
                </table>
              </div>
            </div>
          </div>
        `;
      });

      document.querySelectorAll('.category-form').forEach(form => {
        form.addEventListener('submit', (e) => {
          e.preventDefault();
          const catKey = form.dataset.category;
          const cfg = CATEGORIES[catKey];

          const merchant = cfg.hasMerchant ? document.getElementById(`merchant-${catKey}`).value.trim() : '';
          const title = document.getElementById(`title-${catKey}`).value.trim();
          const amount = parseFloat(document.getElementById(`amount-${catKey}`).value);
          const notes = document.getElementById(`notes-${catKey}`).value.trim();

          if ((cfg.hasMerchant && !merchant) || !title || isNaN(amount) || amount <= 0) {
            showToast('يرجى إدخال جميع البيانات المطلوبة بشكل صحيح');
            return;
          }

          const now = new Date();
          const timeStr = now.toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' });

          const newEntry = {
            id: 'exp_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
            category: catKey,
            merchant,
            title,
            amount,
            notes,
            time: timeStr
          };

          if (!state.expensesByDate[state.selectedDate]) {
            state.expensesByDate[state.selectedDate] = [];
          }
          state.expensesByDate[state.selectedDate].unshift(newEntry);
          saveExpenses();

          form.reset();
          renderAll();
          showToast(`تم حفظ العملية في ${cfg.label} ومزامنتها سحابياً`);
        });
      });
    }

    function renderAll() {
      document.getElementById('currentDayLabel').textContent = formatArabicDate(state.selectedDate);
      updateMerchantSuggestions();
      renderCategoryTables();
      renderSummaryPage();
    }

    function updateMerchantSuggestions() {
      const datalist = document.getElementById('merchants-datalist');
      if (!datalist) return;
      const merchantsSet = new Set();
      Object.values(state.expensesByDate).forEach(list => {
        list.forEach(item => {
          if (item.merchant) merchantsSet.add(item.merchant);
        });
      });
      datalist.innerHTML = Array.from(merchantsSet)
        .map(m => `<option value="${escapeHTML(m)}"></option>`)
        .join('');
    }

    function renderCategoryTables() {
      const dayList = getDayExpenses();

      Object.keys(CATEGORIES).forEach(catKey => {
        const cfg = CATEGORIES[catKey];
        const items = dayList.filter(item => item.category === catKey);
        const total = items.reduce((sum, x) => sum + Number(x.amount), 0);

        document.getElementById(`cat-total-${catKey}`).textContent = formatMoney(total);
        document.getElementById(`cat-count-${catKey}`).textContent = `${items.length} عملية`;

        const tbody = document.getElementById(`tbody-${catKey}`);
        if (items.length === 0) {
          const cols = cfg.hasMerchant ? 7 : 6;
          tbody.innerHTML = `<tr><td colspan="${cols}" class="empty-state">لا توجد مصاريف مسجلة في قسم ${cfg.label} لهذا اليوم</td></tr>`;
          return;
        }

        tbody.innerHTML = items.map((item, idx) => `
          <tr>
            <td>${idx + 1}</td>
            ${cfg.hasMerchant ? `<td><strong>${escapeHTML(item.merchant)}</strong></td>` : ''}
            <td>${escapeHTML(item.title)}</td>
            <td class="amount-cell">${formatMoney(item.amount)}</td>
            <td class="muted">${escapeHTML(item.time || '-')}</td>
            <td class="muted">${escapeHTML(item.notes || '-')}</td>
            <td>
              <div class="action-btns">
                <button type="button" class="mini-btn" onclick="openEditModal('${item.id}')">تعديل</button>
                <button type="button" class="mini-btn del" onclick="deleteExpense('${item.id}')">حذف</button>
              </div>
            </td>
          </tr>
        `).join('');
      });
    }

    function initSummaryFilters() {
      document.getElementById('summaryCategoryFilter').addEventListener('change', renderSummaryPage);
      document.getElementById('summarySearchInput').addEventListener('input', renderSummaryPage);
    }

    function renderSummaryPage() {
      const dayList = getDayExpenses();
      const totals = { wallet: 0, instapay: 0, fawry: 0, merchants: 0 };
      const counts = { wallet: 0, instapay: 0, fawry: 0, merchants: 0 };

      dayList.forEach(item => {
        if (totals[item.category] !== undefined) {
          totals[item.category] += Number(item.amount);
          counts[item.category] += 1;
        }
      });

      const grandTotal = Object.values(totals).reduce((a, b) => a + b, 0);

      document.getElementById('kpi-total').textContent = formatMoney(grandTotal);
      document.getElementById('kpi-count').textContent = `${dayList.length} عملية مسجلة في هذا اليوم`;

      Object.keys(CATEGORIES).forEach(k => {
        document.getElementById(`kpi-${k}`).textContent = formatMoney(totals[k]);
        document.getElementById(`kpi-${k}-count`).textContent = `${counts[k]} عملية`;
      });

      const stackedBar = document.getElementById('stackedBar');
      const distText = document.getElementById('distSummaryText');
      if (grandTotal <= 0) {
        stackedBar.innerHTML = '';
        distText.textContent = 'لا توجد مصاريف مسجلة في هذا اليوم';
      } else {
        stackedBar.innerHTML = Object.keys(CATEGORIES).map(k => {
          const pct = ((totals[k] / grandTotal) * 100).toFixed(1);
          return pct > 0
            ? `<div class="progress-seg" style="width:${pct}%; background:${CATEGORIES[k].color}" title="${CATEGORIES[k].label}: ${pct}%"></div>`
            : '';
        }).join('');
        distText.textContent = Object.keys(CATEGORIES)
          .map(k => `${CATEGORIES[k].label}: ${((totals[k] / grandTotal) * 100).toFixed(0)}%`)
          .join(' | ');
      }

      const catFilter = document.getElementById('summaryCategoryFilter').value;
      const query = document.getElementById('summarySearchInput').value.trim().toLowerCase();

      const filtered = dayList.filter(item => {
        const matchCat = catFilter === 'all' || item.category === catFilter;
        const text = `${item.title} ${item.merchant || ''} ${item.notes || ''}`.toLowerCase();
        const matchQuery = !query || text.includes(query);
        return matchCat && matchQuery;
      });

      const tbody = document.getElementById('summaryTableBody');
      if (filtered.length === 0) {
        tbody.innerHTML = `<tr><td colspan="7" class="empty-state">لا توجد بيانات مطابقة للعرض في هذا اليوم</td></tr>`;
        return;
      }

      tbody.innerHTML = filtered.map((item, idx) => {
        const cfg = CATEGORIES[item.category];
        const detailText = item.category === 'merchants'
          ? `<strong>${escapeHTML(item.merchant)}</strong> — ${escapeHTML(item.title)}`
          : escapeHTML(item.title);

        return `
          <tr>
            <td>${idx + 1}</td>
            <td><span class="cat-badge ${item.category}">${cfg.label}</span></td>
            <td>${detailText}</td>
            <td class="amount-cell">${formatMoney(item.amount)}</td>
            <td class="muted">${escapeHTML(item.time || '-')}</td>
            <td class="muted">${escapeHTML(item.notes || '-')}</td>
            <td>
              <div class="action-btns">
                <button type="button" class="mini-btn" onclick="openEditModal('${item.id}')">تعديل</button>
                <button type="button" class="mini-btn del" onclick="deleteExpense('${item.id}')">حذف</button>
              </div>
            </td>
          </tr>
        `;
      }).join('');
    }

    function initEditModal() {
      const modal = document.getElementById('editModal');
      const close = () => {
        modal.classList.remove('open');
        modal.setAttribute('aria-hidden', 'true');
      };

      document.getElementById('closeModalBtn').addEventListener('click', close);
      document.getElementById('cancelModalBtn').addEventListener('click', close);
      modal.addEventListener('click', (e) => { if (e.target === modal) close(); });
      document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && modal.classList.contains('open')) close();
      });

      document.getElementById('editExpenseForm').addEventListener('submit', (e) => {
        e.preventDefault();
        const id = document.getElementById('editExpenseId').value;
        const list = getDayExpenses();
        const idx = list.findIndex(x => x.id === id);
        if (idx === -1) return;

        const item = list[idx];
        if (item.category === 'merchants') {
          item.merchant = document.getElementById('editMerchantInput').value.trim();
        }
        item.title = document.getElementById('editTitleInput').value.trim();
        item.amount = parseFloat(document.getElementById('editAmountInput').value);
        item.notes = document.getElementById('editNotesInput').value.trim();

        saveExpenses();
        close();
        renderAll();
        showToast('تم تحديث بيانات العملية ومزامنتها');
      });
    }

    window.openEditModal = function(id) {
      const item = getDayExpenses().find(x => x.id === id);
      if (!item) return;

      document.getElementById('editExpenseId').value = item.id;
      const merchGroup = document.getElementById('editMerchantGroup');
      const merchInput = document.getElementById('editMerchantInput');

      if (item.category === 'merchants') {
        merchGroup.style.display = 'block';
        merchInput.required = true;
        merchInput.value = item.merchant || '';
      } else {
        merchGroup.style.display = 'none';
        merchInput.required = false;
      }

      document.getElementById('editTitleInput').value = item.title;
      document.getElementById('editAmountInput').value = item.amount;
      document.getElementById('editNotesInput').value = item.notes || '';
      const m = document.getElementById('editModal');
      m.classList.add('open');
      m.setAttribute('aria-hidden', 'false');
    };

    window.deleteExpense = function(id) {
      if (!confirm('هل أنت متأكد من حذف هذه العملية؟')) return;
      const list = getDayExpenses();
      state.expensesByDate[state.selectedDate] = list.filter(x => x.id !== id);
      if (state.expensesByDate[state.selectedDate].length === 0) {
        delete state.expensesByDate[state.selectedDate];
      }
      saveExpenses();
      renderAll();
      showToast('تم حذف العملية');
    };

    function initBarcodeSection() {
      const form = document.getElementById('barcodeForm');
      const codeInput = document.getElementById('barcodeInput');
      const nameInput = document.getElementById('itemNameInput');
      const priceInput = document.getElementById('itemPriceInput');
      const catInput = document.getElementById('itemCategoryInput');

      document.getElementById('generateBarcodeBtn').addEventListener('click', () => {
        const randomCode = '622' + Math.floor(1000000000 + Math.random() * 9000000000);
        codeInput.value = randomCode;
        nameInput.focus();
      });

      codeInput.addEventListener('change', () => {
        const code = codeInput.value.trim();
        const existing = state.barcodes.find(b => b.code === code);
        if (existing) {
          nameInput.value = existing.name;
          priceInput.value = existing.price || '';
          catInput.value = existing.category || '';
          showToast('هذا الباركود مسجل مسبقاً — يمكنك تعديل بياناته وحفظها');
        }
      });

      form.addEventListener('submit', (e) => {
        e.preventDefault();
        const code = codeInput.value.trim();
        const name = nameInput.value.trim();
        const price = priceInput.value ? parseFloat(priceInput.value) : null;
        const category = catInput.value.trim();

        if (!code || !name) return;

        const existingIdx = state.barcodes.findIndex(b => b.code === code);
        if (existingIdx !== -1) {
          state.barcodes[existingIdx] = { code, name, price, category };
          showToast('تم تحديث بيانات الصنف ومزامنتها سحابياً');
        } else {
          state.barcodes.unshift({ code, name, price, category });
          showToast('تم حفظ الصنف والباركود سحابياً');
        }

        saveBarcodes();
        form.reset();
        codeInput.focus();
        renderBarcodeTable();
      });

      document.getElementById('barcodeSearchInput').addEventListener('input', renderBarcodeTable);
      renderBarcodeTable();
    }

    function renderBarcodeTable() {
      const query = document.getElementById('barcodeSearchInput').value.trim().toLowerCase();
      const filtered = state.barcodes.filter(b =>
        b.code.toLowerCase().includes(query) ||
        b.name.toLowerCase().includes(query) ||
        (b.category && b.category.toLowerCase().includes(query))
      );

      document.getElementById('barcodeTotalCount').textContent = state.barcodes.length;
      const tbody = document.getElementById('barcodeTableBody');

      if (filtered.length === 0) {
        tbody.innerHTML = `<tr><td colspan="5" class="empty-state">لا توجد أصناف مسجلة مطابقة للبحث</td></tr>`;
        return;
      }

      tbody.innerHTML = filtered.map(item => `
        <tr>
          <td><span class="barcode-pill">${escapeHTML(item.code)}</span></td>
          <td><strong>${escapeHTML(item.name)}</strong></td>
          <td>${item.price !== null ? formatMoney(item.price) : '<span class="muted">-</span>'}</td>
          <td class="muted">${escapeHTML(item.category || '-')}</td>
          <td>
            <div class="action-btns">
              <button type="button" class="mini-btn" onclick="editBarcode('${escapeHTML(item.code)}')">تعديل</button>
              <button type="button" class="mini-btn" onclick="copyText('${escapeHTML(item.code)}')">نسخ</button>
              <button type="button" class="mini-btn del" onclick="deleteBarcode('${escapeHTML(item.code)}')">حذف</button>
            </div>
          </td>
        </tr>
      `).join('');
    }

    window.copyText = function(text) {
      if (navigator.clipboard && window.isSecureContext) {
        navigator.clipboard.writeText(text).catch(() => fallbackCopy(text));
      } else {
        fallbackCopy(text);
      }
      showToast(`تم نسخ الباركود: ${text}`);
    };

    function fallbackCopy(text) {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand('copy'); } catch (_) {}
      ta.remove();
    }

    window.editBarcode = function(code) {
      const item = state.barcodes.find(b => b.code === code);
      if (!item) return;
      document.getElementById('barcodeInput').value = item.code;
      document.getElementById('itemNameInput').value = item.name;
      document.getElementById('itemPriceInput').value = item.price ?? '';
      document.getElementById('itemCategoryInput').value = item.category || '';
      document.getElementById('itemNameInput').focus();
      showToast('تم تحميل الصنف للتعديل');
    };

    window.deleteBarcode = function(code) {
      if (!confirm('هل تريد حذف هذا الصنف من قاعدة الباركود؟')) return;
      state.barcodes = state.barcodes.filter(b => b.code !== code);
      saveBarcodes();
      renderBarcodeTable();
      showToast('تم حذف الصنف');
    };

    function initBackupAndHelp() {
      document.getElementById('syncNowBtn').addEventListener('click', () => {
        state.updatedAt = Date.now();
        pushToCloud(false);
      });

      document.getElementById('forceCloudPushBtn').addEventListener('click', () => {
        state.updatedAt = Date.now();
        pushToCloud(false);
      });

      document.getElementById('exportDayCsvBtn').addEventListener('click', () => {
        const dayList = getDayExpenses();
        if (dayList.length === 0) {
          showToast('لا توجد مصاريف في هذا اليوم لتصديرها');
          return;
        }

        const headers = ['التاريخ', 'القسم', 'اسم التاجر', 'البيان', 'المبلغ', 'الوقت', 'ملاحظات'];
        const rows = dayList.map(item => [
          state.selectedDate,
          CATEGORIES[item.category]?.label || item.category,
          item.merchant || '',
          item.title,
          item.amount,
          item.time || '',
          item.notes || ''
        ]);

        const csvContent = '\uFEFF' + [headers, ...rows]
          .map(r => r.map(v => `"${String(v).replace(/"/g, '""')}"`).join(','))
          .join('\n');

        const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
        triggerDownload(blob, `مصاريف_${state.selectedDate}.csv`);
        showToast('تم تصدير ملف مصاريف اليوم');
      });

      document.getElementById('downloadBackupBtn').addEventListener('click', () => {
        const backup = {
          exportedAt: new Date().toISOString(),
          expensesByDate: state.expensesByDate,
          barcodes: state.barcodes
        };
        const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
        triggerDownload(blob, `نسخة_احتياطية_المصاريف_${getTodayISO()}.json`);
        showToast('تم تحميل النسخة الاحتياطية بنجاح');
      });

      document.getElementById('restoreBackupInput').addEventListener('change', (e) => {
        const file = e.target.files[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = (ev) => {
          try {
            const data = JSON.parse(ev.target.result);
            if (data.expensesByDate && Array.isArray(data.barcodes)) {
              state.expensesByDate = data.expensesByDate;
              state.barcodes = data.barcodes;
              saveExpenses();
              saveBarcodes();
              renderAll();
              renderBarcodeTable();
              showToast('تمت استعادة البيانات ورفعها إلى السحابة!');
            } else {
              showToast('ملف النسخة الاحتياطية غير صالح');
            }
          } catch {
            showToast('تعذر قراءة الملف');
          }
          e.target.value = '';
        };
        reader.readAsText(file);
      });

      document.getElementById('clearDayBtn').addEventListener('click', () => {
        const count = getDayExpenses().length;
        if (count === 0) {
          showToast('لا توجد مصاريف مسجلة في هذا اليوم أصلاً');
          return;
        }
        if (!confirm(`سيتم حذف جميع مصاريف تاريخ (${state.selectedDate}) وعددها ${count} عملية. هل أنت متأكد؟`)) return;
        delete state.expensesByDate[state.selectedDate];
        saveExpenses();
        renderAll();
        showToast('تم مسح مصاريف اليوم المحدد');
      });
    }

    function triggerDownload(blob, filename) {
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    }

    function escapeHTML(str) {
      return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
    }

    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', bootApp);
    } else {
      bootApp();
    }
