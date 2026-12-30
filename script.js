// ==========================================
// === FIREBASE: ІНІЦІАЛІЗАЦІЯ ТА АВТОРИЗАЦІЯ ===
// ==========================================

const firebaseConfig = {
  apiKey: "AIzaSyCtG8ntauKXBLnxDLgpDRNdzrgwR59fHAs",
  authDomain: "ultranet-tools.firebaseapp.com",
  projectId: "ultranet-tools",
  storageBucket: "ultranet-tools.firebasestorage.app",
  messagingSenderId: "859456074205",
  appId: "1:859456074205:web:834efebff45562e8d60634",
  measurementId: "G-64HX9KYJS0"
};

// Запускаємо Firebase
firebase.initializeApp(firebaseConfig);
const auth = firebase.auth();
const db = firebase.firestore();

// === УВІМКНЕННЯ ОФЛАЙН РЕЖИМУ ===
db.enablePersistence({ synchronizeTabs: true })
  .catch(function(err) {
      console.warn("Помилка активації офлайн режиму Firebase:", err);
  });
  

let currentUser = null;
let authStateResolved = false; 
let quickNotesArray = [];

// === ГЕНЕРАТОР УНІКАЛЬНИХ ID (UUID) ===
function generateUUID() {
    return Date.now().toString(36) + Math.random().toString(36).substring(2);
}

function formatSyncDateTime(date) {
    if (!date) return 'ще не синхронізовано';
    const now = new Date();
    const time = date.toLocaleTimeString('uk-UA', { hour: '2-digit', minute: '2-digit' });
    if (date.toDateString() === now.toDateString()) return `Сьогодні, ${time}`;
    const yesterday = new Date(now);
    yesterday.setDate(now.getDate() - 1);
    if (date.toDateString() === yesterday.toDateString()) return `Вчора, ${time}`;
    return `${date.toLocaleDateString('uk-UA', { day: '2-digit', month: '2-digit', year: 'numeric' })}, ${time}`;
}

// Оновлює постійний напис праворуч. status може бути: 'syncing', 'success', 'error'
function updateSyncTimeDisplay(date, status = 'success') {
    if (!currentUser) return; 

    const el = document.getElementById('sync-time-display');
    if (!el) return;
    el.classList.add('visible');
    el.classList.remove('sync-success', 'syncing', 'sync-error');
    el.style.color = ''; // Фікс: скидаємо помаранчевий колір помилки при новому статусі
    void el.offsetWidth; // Хак для перезапуску анімації

    if (status === 'syncing') {
        el.classList.add('syncing');
        el.innerHTML = `<i class="fas fa-sync-alt"></i> Синхронізація...`;
    } else if (status === 'error') {
        el.classList.add('sync-error');
        el.innerHTML = `<i class="fa-solid fa-cloud-arrow-down"></i> Збережено локально (Офлайн)`;
        el.style.color = '#f39c12';
    } else {
        el.classList.add('sync-success');
        el.innerHTML = `<i class="fas fa-check-circle"></i> Синхр.: ${formatSyncDateTime(date)}`;
    }
}

function markSyncedNow() {
    if (!currentUser) return; 
    
    const now = new Date();
    localStorage.setItem('lastSyncTime', now.toISOString());
    updateSyncTimeDisplay(now, 'success');
}

function hideSyncTimeDisplay() {
    const el = document.getElementById('sync-time-display');
    if (!el) return;

    // Робимо плавне розчинення перед тим, як прибрати елемент
    el.style.transition = 'opacity 0.25s ease, transform 0.25s ease';
    el.style.opacity = '0';
    el.style.transform = 'translateY(3px)';

    // Через 250мс (коли анімація завершиться) фізично ховаємо його
    setTimeout(() => {
        el.classList.remove('visible', 'syncing', 'sync-success', 'sync-error');
        el.innerHTML = '';
        el.style.opacity = '';
        el.style.transform = '';
        el.style.transition = '';
    }, 250);
}

// =========================================================================
// === ОБРОБНИК СТАТУСУ ВХОДУ (АВТОРИЗАЦІЯ / ГОСТЬОВИЙ РЕЖИМ) ===
// =========================================================================

auth.onAuthStateChanged(async (user) => {
    authStateResolved = true;
    document.getElementById('auth-container')?.classList.remove('is-loading');

    currentUser = user;
    const loginBtn = document.getElementById('login-google-btn');
    const userInfoWrapper = document.getElementById('user-info-wrapper');
    const userInfo = document.getElementById('user-info');
    const userAvatar = document.getElementById('user-avatar');

    if (user) {
        // === КОРИСТУВАЧ АВТОРИЗОВАНИЙ ===
        animatedAuthSwitch(loginBtn, userInfoWrapper);

        // Безпечне отримання імені (якщо displayName відсутній — беремо логін з email)
        let firstName = 'Користувач';
        if (user.displayName && user.displayName.trim()) {
            firstName = user.displayName.split(' ')[0];
        } else if (user.email) {
            firstName = user.email.split('@')[0];
        }

        if (userInfo) userInfo.textContent = firstName;
        if (userAvatar) {
            userAvatar.src = user.photoURL || '';
            userAvatar.style.display = user.photoURL ? 'block' : 'none';
        }

        checkEmptyTemplatesState();

        const cached = localStorage.getItem('lastSyncTime');
        if (cached) updateSyncTimeDisplay(new Date(cached), 'success');

        await loadUserDataFromCloud();

    } else {
        // === КОРИСТУВАЧ НЕ АВТОРИЗОВАНИЙ (ГІСТЬ) ===
        animatedAuthSwitch(userInfoWrapper, loginBtn);

        if (userInfo) userInfo.textContent = '';
        if (userAvatar) {
            userAvatar.src = '';
            userAvatar.style.display = 'none';
        }
        hideSyncTimeDisplay();
        checkEmptyTemplatesState();
    }
});

// === ЗАМОК СИНХРОНІЗАЦІЇ ===
// Блокує локальне збереження, поки дані вантажаться з хмари і малюються на екрані
let isCloudSyncing = false; 

const SyncManager = {
    timeout: null,
    pending: false,

    trigger() {
        // Якщо ми зараз вантажимо дані з хмари - ігноруємо будь-які спроби збереження!
        if (!currentUser || isCloudSyncing) return;

        this.pending = true;
        clearTimeout(this.timeout);

        // Офлайн: дані вже збережені локально, у хмару підуть, коли з'явиться інтернет
        if (!navigator.onLine) {
            updateSyncTimeDisplay(null, 'error');
            return;
        }

        this.timeout = setTimeout(() => this.flush(), 3000);
    },

    async flush() {
        if (!this.pending || !currentUser || isCloudSyncing) return;
        clearTimeout(this.timeout);

        // Офлайн: pending залишаємо true, щоб відправити при поверненні мережі
        if (!navigator.onLine) {
            updateSyncTimeDisplay(null, 'error');
            return;
        }

        this.pending = false;
        updateSyncTimeDisplay(null, 'syncing');

        try {
            const templates = JSON.parse(localStorage.getItem('textTemplates') || '[]');
            const quickNotes = JSON.parse(localStorage.getItem('quickNotesData') || '[]');
            const loginHistory = JSON.parse(localStorage.getItem('loginHistory') || '[]');
            const templateOrder = JSON.parse(localStorage.getItem('templateOrder') || '[]');
            const quickNotesOrder = JSON.parse(localStorage.getItem('quickNotesOrder') || '[]');

            const userRef = db.collection('users').doc(currentUser.uid);

            const writePromise = userRef.set({
                templates: templates,
                templateOrder: templateOrder,
                quickNotes: quickNotes,
                quickNotesOrder: quickNotesOrder,
                loginHistory: loginHistory,
                updatedAt: Date.now()
            }, { merge: true });

            // Якщо сервер не підтвердив запис за 5 сек - вважаємо, що мережі немає
            const result = await Promise.race([
                writePromise.then(() => 'ok'),
                new Promise(resolve => setTimeout(() => resolve('timeout'), 5000))
            ]);

            if (result === 'timeout') {
                updateSyncTimeDisplay(null, 'error');
                // Запис стоїть у черзі Firebase; коли мережа повернеться - оновимо статус
                writePromise.then(() => {
                    console.log('☁️ [SYNC] Відкладений запис дійшов до хмари');
                    markSyncedNow();
                }).catch(() => {});
                return;
            }

            console.log(`☁️ [SYNC] Успішно збережено в хмару: ${templates.length} шаблонів`);
            markSyncedNow();
        } catch (error) {
            console.error("❌ [SYNC ERROR] Помилка запису в Firebase:", error);
            updateSyncTimeDisplay(null, 'error');
            this.pending = true;
        }
    }
};

// Інтернет зник / повернувся
window.addEventListener('offline', () => {
    if (currentUser && SyncManager.pending) updateSyncTimeDisplay(null, 'error');
});
window.addEventListener('online', () => {
    if (!currentUser) return;
    if (SyncManager.pending) {
        updateSyncTimeDisplay(null, 'syncing');
        SyncManager.flush();
    }
});

window.addEventListener('beforeunload', () => {
    if (SyncManager.pending) {
        SyncManager.flush();
    }
});

function syncTemplatesToCloud() { SyncManager.trigger(); }
function syncNotesToCloud() { SyncManager.trigger(); }
function syncHistoryToCloud() { SyncManager.trigger(); }

let saveDebounceTimer;
const debouncedSaveTemplates = () => {
    clearTimeout(saveDebounceTimer);
    saveDebounceTimer = setTimeout(() => {
        saveTemplates(true);
    }, 400);
};

// --- ФУНКЦІЯ ОЧИЩЕННЯ ВІД ДУБЛІКАТІВ ---
function cleanDuplicates(arr, type) {
    if (!arr || !Array.isArray(arr)) return [];
    
    const uniqueMap = new Map();
    const contentSet = new Set();
    
    const sorted = [...arr].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));

    sorted.forEach(item => {
        if (!item) return;
        
        let signature = '';
        let hasContent = false;

        if (type === 'templates') {
            const name = (item.name || '').trim().toLowerCase();
            const content = (item.content || '').trim().toLowerCase();
            hasContent = (name.length > 0 || content.length > 0);
            signature = `${name}|||${content}`;
        } else if (type === 'notes') {
            const text = (item.text || '').trim().toLowerCase();
            hasContent = (text.length > 0);
            signature = text;
        }

        // Якщо елемент порожній (тільки створений) — перевіряємо тільки унікальність ID.
        // Якщо заповнений — перевіряємо і ID, і однаковий зміст.
        if (!uniqueMap.has(item.id)) {
            if (!hasContent || !contentSet.has(signature)) {
                uniqueMap.set(item.id, item);
                if (hasContent) contentSet.add(signature);
            }
        }
    });

    return Array.from(uniqueMap.values());
}

// --- ЗАВАНТАЖЕННЯ ДАНИХ З ХМАРИ (ХМАРА — ГОЛОВНИЙ ХАЗЯЇН) ---
async function loadUserDataFromCloud() {
    if (!currentUser) return;

    isCloudSyncing = true; 

    try {
        const userRef = db.collection('users').doc(currentUser.uid);
        const docSnap = await userRef.get();
        let cloudData = docSnap.exists ? docSnap.data() : null;

        let localTemplates = JSON.parse(localStorage.getItem('textTemplates') || '[]');
        let localNotes = JSON.parse(localStorage.getItem('quickNotesData') || '[]');

        if (cloudData) {
            let cloudTemplates = cleanDuplicates(cloudData.templates || [], 'templates');
            let cloudNotes = cleanDuplicates(cloudData.quickNotes || [], 'notes');
            let cloudHistory = cloudData.loginHistory || [];

            // ОБ'ЄДНАННЯ ПРАЦЮЄ ТІЛЬКИ ЯКЩО КОРИСТУВАЧ ЩОЙНО НАТИСНУВ "УВІЙТИ"
            // (при звичайному F5 воно НЕ спрацює і не воскресить видалені шаблони)
            if (isExplicitLoginAction) {
                let hasNewGuestData = false;

                if (localTemplates.length > 0) {
                    const combined = cleanDuplicates([...cloudTemplates, ...localTemplates], 'templates');
                    if (combined.length > cloudTemplates.length) {
                        cloudTemplates = combined;
                        hasNewGuestData = true;
                    }
                }

                if (localNotes.length > 0) {
                    const combinedN = cleanDuplicates([...cloudNotes, ...localNotes], 'notes');
                    if (combinedN.length > cloudNotes.length) {
                        cloudNotes = combinedN;
                        hasNewGuestData = true;
                    }
                }

                if (hasNewGuestData) {
                    setTimeout(() => { SyncManager.trigger(); }, 1000);
                }

                isExplicitLoginAction = false; // Скидаємо прапорець після об'єднання
            }

            // Відновлюємо порядок (якщо був)
            let cloudTplOrder = cloudData.templateOrder || [];
            if (cloudTplOrder.length > 0) {
                cloudTemplates.sort((a, b) => {
                    let idxA = cloudTplOrder.indexOf(a.id);
                    let idxB = cloudTplOrder.indexOf(b.id);
                    return (idxA === -1 ? 9999 : idxA) - (idxB === -1 ? 9999 : idxB);
                });
            }

            let cloudNotesOrder = cloudData.quickNotesOrder || [];
            if (cloudNotesOrder.length > 0) {
                cloudNotes.sort((a, b) => {
                    let idxA = cloudNotesOrder.indexOf(a.id);
                    let idxB = cloudNotesOrder.indexOf(b.id);
                    return (idxA === -1 ? 9999 : idxA) - (idxB === -1 ? 9999 : idxB);
                });
            }

            // ХМАРА ПОВНІСТЮ ПЕРЕЗАПИСУЄ КЕШ (видалене на ПК 1 зникне і на ПК 2!)
            localStorage.setItem('textTemplates', JSON.stringify(cloudTemplates));
            localStorage.setItem('templateOrder', JSON.stringify(cloudTemplates.map(t => t.id)));
            
            localStorage.setItem('quickNotesData', JSON.stringify(cloudNotes));
            localStorage.setItem('quickNotesOrder', JSON.stringify(cloudNotes.map(n => n.id)));
            quickNotesArray = cloudNotes;
            
            localStorage.setItem('loginHistory', JSON.stringify(cloudHistory));

        } else if (localTemplates.length > 0 || localNotes.length > 0) {
            // Перший вхід у житті в абсолютно порожній акаунт
            setTimeout(() => { SyncManager.trigger(); }, 1000);
        }

        // Оновлюємо інтерфейс
        loadTemplates();
        renderQuickNotes();
        renderHistory(JSON.parse(localStorage.getItem('loginHistory') || '[]'));

        const syncDate = (cloudData && cloudData.updatedAt) ? new Date(cloudData.updatedAt) : new Date();
        localStorage.setItem('lastSyncTime', syncDate.toISOString());
        updateSyncTimeDisplay(syncDate, 'success');

        console.log(`✅ [LOAD DONE] Інтерфейс узгоджено з хмарою. Шаблонів: ${JSON.parse(localStorage.getItem('textTemplates') || '[]').length}`);

    } catch (error) {
        console.error("❌ [LOAD ERROR] Помилка завантаження з хмари:", error);
        updateSyncTimeDisplay(null, 'error');
    } finally {
        setTimeout(() => { isCloudSyncing = false; }, 500);
    }
}

// Прапорець: чи це був реальний клік по кнопці "Увійти"
let isExplicitLoginAction = false;

// Функція для кнопки "Увійти"
function loginWithGoogle() {
    isExplicitLoginAction = true; // Фіксуємо, що користувач САМ натиснув кнопку входу
    const provider = new firebase.auth.GoogleAuthProvider();
    auth.signInWithPopup(provider).catch((error) => {
        isExplicitLoginAction = false;
        console.error("Помилка входу:", error);
        showNotification("Помилка входу через Google", 'error');
    });
}

function logoutFromGoogle() {
    auth.signOut().then(() => {
        // Ми НЕ очищаємо шаблони та нотатки — вони залишаються доступні в гостьовому режимі
        localStorage.removeItem('lastSyncTime');
        hideSyncTimeDisplay();
        checkEmptyTemplatesState();
        showNotification("Ви вийшли з акаунта", 'info');
    }).catch((error) => {
        console.error("Помилка виходу:", error);
        showNotification("Помилка під час виходу з акаунта", 'error');
    });
}

// Проста плавна зміна кнопки "Увійти" <-> картки користувача.
const AUTH_SWITCH_DURATION = 220; // мс — має збігатись з transition у CSS

// Розумна плавна зміна розміру пігулки (FLIP Animation)
function animatedAuthSwitch(hideEl, showEl) {
    if (!hideEl || !showEl) return;

    const pill = document.getElementById('unified-pill');
    if (!pill) return;

    // Якщо це перше завантаження (відбувається миттєво без анімації)
    if (!pill.classList.contains('initialized')) {
        pill.classList.add('initialized');
        hideEl.classList.add('auth-hidden');
        showEl.classList.remove('auth-hidden');
        return;
    }

    // 1. Фіксуємо поточну ширину пігулки, щоб вона не смикнулася
    const startWidth = pill.offsetWidth;
    pill.style.width = startWidth + 'px';

    // 2. Підміняємо контент 
    // (старий стає position:absolute і зникає, новий з'являється)
    hideEl.classList.add('auth-hidden');
    showEl.classList.remove('auth-hidden');

    // 3. Вимірюємо, яку ширину потребує новий контент
    pill.style.width = 'max-content'; 
    const targetWidth = pill.offsetWidth;

    // 4. Миттєво повертаємо на стартову ширину для початку анімації
    pill.style.width = startWidth + 'px';

    // 5. Змушуємо браузер запам'ятати стартову ширину (Reflow hack)
    void pill.offsetHeight;

    // 6. Запускаємо CSS-анімацію розширення/звуження до нової ширини
    pill.style.width = targetWidth + 'px';

    // 7. Очищаємо жорстко задану ширину після завершення анімації (350мс),
    // щоб пігулка залишалася "гумовою" (якщо, наприклад, зміниться шрифт)
    setTimeout(() => {
        pill.style.width = ''; 
    }, 350); 
}

function clearAllTemplates() {
    const templatesGrid = document.getElementById('templates-grid-wrapper');
    if (!templatesGrid || templatesGrid.children.length === 0) {
        showNotification("Немає шаблонів для видалення.", 'warning');
        return; 
    }
    if (confirm('УВАГА: Видалити ВСІ шаблони?')) {
        templatesGrid.innerHTML = ''; 
        saveTemplates(); 
        checkEmptyTemplatesState();
        showNotification("Усі шаблони видалено.", 'success');
    }
}

let lastGeneratedLogin = ''; // Зберігатиме останній згенерований логін

function updateSegmentIndicator(control, animate = true) {
    if (!control) return;
    const activeBtn = control.querySelector('.segment-btn.active');
    if (!activeBtn) return;

    if (!animate) {
        control.classList.remove('is-ready');
    }

    control.style.setProperty('--seg-x', `${activeBtn.offsetLeft}px`);
    control.style.setProperty('--seg-w', `${activeBtn.offsetWidth}px`);

    if (!animate) {
        requestAnimationFrame(() => control.classList.add('is-ready'));
    }
}

function restoreActiveDeviceType() {
    const control = document.querySelector('.segmented-control');
    const savedDevice = localStorage.getItem('activeDeviceType');

    if (savedDevice && control) {
        const buttons = control.querySelectorAll('.segment-btn');
        const targetBtn = Array.from(buttons).find(btn => {
            const onclickAttr = btn.getAttribute('onclick') || '';
            return onclickAttr.includes(`'${savedDevice}'`) || btn.textContent.trim().toLowerCase() === savedDevice;
        });

        if (targetBtn) {
            buttons.forEach(btn => btn.classList.remove('active'));
            targetBtn.classList.add('active');
        }
    }

        updateSegmentIndicator(control, false);
}

// Отримує поточний обраний тип
function getActiveDeviceType() {
    const activeBtn = document.querySelector('.segmented-control .segment-btn.active');
    if (activeBtn) {
        const match = (activeBtn.getAttribute('onclick') || '').match(/'([^']+)'/);
        return match ? match[1].toLowerCase() : activeBtn.textContent.trim().toLowerCase();
    }
    return localStorage.getItem('activeDeviceType') || 'gpon';
}

// Спрацьовує при кліку на кнопки-вкладки
window.changeDeviceType = function(event, deviceName) {
    const control = event.currentTarget.parentElement;
    const buttons = control.querySelectorAll('.segment-btn');
    buttons.forEach(btn => btn.classList.remove('active'));
    event.currentTarget.classList.add('active');
    updateSegmentIndicator(control, true);
    localStorage.setItem('activeDeviceType', deviceName);
    displayCommands(deviceName);
};
    
    let isAutoResetEnabled = false; 
    
    function switchTab(tabId) {
        const tabs = document.querySelectorAll('.tab-button');
        const contents = document.querySelectorAll('.container[data-content]');
        
        localStorage.setItem('activeTab', tabId); 
        
        contents.forEach(content => content.classList.remove('active'));
        tabs.forEach(tab => tab.classList.remove('active'));

        const activeContent = document.querySelector(`.container[data-content="${tabId}"]`);
        const activeButton = document.querySelector(`.tab-button[data-tab="${tabId}"]`);

        if (activeContent) {
            activeContent.classList.add('active');
            
            const defaultWidth = activeContent.getAttribute('data-default-width') || '100%';
            const defaultHeight = activeContent.getAttribute('data-default-height') || '600px';
            
            activeContent.style.setProperty('--local-width', defaultWidth);
            activeContent.style.setProperty('--local-height', defaultHeight);
                        document.querySelector('.tab-content-wrapper').style.minHeight = '0px';
            
            if (tabId === 'gpon-commands') {
                const commandOutput = document.getElementById('command-output');
                if (commandOutput && commandOutput.children.length === 0) {
                    displayCommands(getActiveDeviceType());
                }
                requestAnimationFrame(() => {
                    updateSegmentIndicator(document.querySelector('.segmented-control'), false);
                });

                if (tabId === 'text-templates') {
                activeContent.querySelectorAll('.template-config-bar.active .config-olt-select')
                    .forEach(el => el._refreshScroll?.());
            }
            }
        }
        if (activeButton) {
            activeButton.classList.add('active');
        }
        if (typeof handleCalcFloatingOnTabSwitch === 'function') {
            handleCalcFloatingOnTabSwitch(tabId);
        }
    }

function setupTabs() {
        const tabs = document.querySelectorAll('.tab-button');
        let initialTab = localStorage.getItem('activeTab') || 'login-generator';
        if (!document.querySelector(`.container[data-content="${initialTab}"]`)) {
            initialTab = 'login-generator';
        }

        tabs.forEach(tab => {
            tab.addEventListener('click', () => {
                const tabId = tab.getAttribute('data-tab');
                switchTab(tabId);
            });
        });

        setDatesToTodayAndTomorrowAtMidnight();
        loadAutoResetState();
        calculateDifference();
        if (isAutoResetEnabled) startResetTimer();

        switchTab(initialTab);
    }

    function transliterate(text) {
    const mapping = {
      'а': 'a', 'б': 'b', 'в': 'v', 'г': 'h', 'ґ': 'g', 'д': 'd', 'е': 'e', 'ж': 'zh', 'з': 'z', 'и': 'y', 'і': 'i', 'й': 'i',
      'к': 'k', 'л': 'l', 'м': 'm', 'н': 'n', 'о': 'o', 'п': 'p', 'р': 'r', 'с': 's', 'т': 't', 'у': 'u', 'ф': 'f', 'х': 'kh',
      'ц': 'ts', 'ч': 'ch', 'ш': 'sh', 'щ': 'shch', 'ь': '', 'є': 'ie', 'ї': 'i', 'ю': 'iu', 'я': 'ia'
    };
    
    // Видаляємо всі види апострофів перед обробкою
    text = text.toLowerCase().replace(/['’ʼ]/g, "");

    const positionalRules = {
        'є': { start: 'ye', other: 'ie' }, 'ї': { start: 'yi', other: 'i' }, 'й': { start: 'y', other: 'i' },
        'ю': { start: 'yu', other: 'iu' }, 'я': { start: 'ya', other: 'ia' }
    };

    let result = '';
    for (let i = 0; i < text.length; i++) {
        const char = text[i];
        if (char === 'з' && i + 1 < text.length && text[i + 1] === 'г') {
            result += 'zgh'; i++; continue;
        }
        if (positionalRules[char]) {
            const isStartOfWord = (i === 0 || text[i-1] === ' ');
            result += isStartOfWord ? positionalRules[char].start : positionalRules[char].other;
        } else if (mapping[char]) {
            result += mapping[char];
        } else if (/[a-z0-9]/.test(char)) {
            result += char;
        }
    }
    return result;
}

// === ФУНКЦІЯ ОТРИМАННЯ ВАРІАНТІВ ЛОГІНІВ З ПІБ ===
function getLoginVariants(fullName) {
    fullName = fullName.trim();
    if (!fullName) return [];
    
    const companyRegex = /(^|\s)(фоп|тов|тзов|пп|ат|прат|пат|ват|зат|тдв|кб|го|гс|кп|дп|фг|сфг|осбб|жбк|бф|нвп|зош|нвк|днз|црл)(\s|$)/i;
    const strictCompanyKeyword = /^(фоп|тов|тзов|пп|ат|прат|пат|ват|зат|тдв|кб|го|гс|кп|дп|фг|сфг|осбб|жбк|бф|нвп|зош|нвк|днз|црл)$/i;

    const parts = fullName.split(/\s+/).filter(p => p.length > 0);
    const isCompany = companyRegex.test(fullName.toLowerCase()) || parts.length > 3 || /\d/.test(fullName) || /["“”«»]/.test(fullName);
    
    // Використовуємо Map, щоб уникнути дублікатів логінів
    let variantsMap = new Map(); 
    const addVariant = (login, label) => {
        if (login && !variantsMap.has(login)) variantsMap.set(login, label);
    };

    if (isCompany) {
        let loginFull = transliterate(fullName).replace(/[^a-z0-9]/g, '');
        addVariant(loginFull, 'Повний');

        let abbrLogin = '';
        parts.forEach(part => {
            let cleanPart = part.replace(/[^a-zA-Zа-яА-ЯіїєґІЇЄҐ0-9]/g, '');
            if (!cleanPart) return; 
            if (strictCompanyKeyword.test(cleanPart) || /\d/.test(cleanPart)) {
                abbrLogin += transliterate(cleanPart).replace(/[^a-z0-9]/g, '');
            } else {
                abbrLogin += transliterate(cleanPart.charAt(0)).replace(/[^a-z0-9]/g, '');
            }
        });
        if (abbrLogin !== loginFull) addVariant(abbrLogin, 'Скорочений');
    } else {
        if (parts.length < 3) {
            let loginFull = parts.map(part => transliterate(part)).join('').replace(/[^a-z0-9]/g, '');
            addVariant(loginFull, 'Повний');
            
            let loginAbbr = parts.map(part => {
                let cleanPart = part.replace(/[^a-zA-Zа-яА-ЯіїєґІЇЄҐ0-9]/g, '');
                return cleanPart ? transliterate(cleanPart.charAt(0)) : '';
            }).join('').replace(/[^a-z0-9]/g, '');
            if (loginAbbr !== loginFull) addVariant(loginAbbr, 'Скорочений');
        } else {
            let surname = transliterate(parts[0]).replace(/[^a-z0-9]/g, '');
            let nameFull = transliterate(parts[1]).replace(/[^a-z0-9]/g, '');
            let patronymicFull = transliterate(parts[2]).replace(/[^a-z0-9]/g, '');
            let nameInitial = nameFull.charAt(0);
            let patronymicInitial = patronymicFull.charAt(0);

            addVariant(surname + nameInitial + patronymicInitial, 'Прізвище + ініціали');
            addVariant(surname + nameFull + patronymicFull, 'Повний');
        }
    }
    
    // Перетворюємо Map назад у зручний масив об'єктів
    return Array.from(variantsMap, ([login, label]) => ({ login, label }));
}

// === ТУМБЛЕР: АВТООЧИЩЕННЯ ПОЛЯ ПІБ ===
let isAutoClearLoginEnabled = localStorage.getItem('loginAutoClear') !== 'false'; // За замовчуванням увімкнено

function toggleLoginAutoClear() {
    isAutoClearLoginEnabled = !isAutoClearLoginEnabled;
    localStorage.setItem('loginAutoClear', isAutoClearLoginEnabled);
    
    const btn = document.getElementById('login-autoclear-btn');
    if (btn) btn.classList.toggle('active', isAutoClearLoginEnabled);
    
    showNotification(isAutoClearLoginEnabled ? "Автоочищення текстового поля увімкнено" : "Автоочищення текстового поля вимкнено");
}

document.addEventListener('DOMContentLoaded', () => {
    const btn = document.getElementById('login-autoclear-btn');
    if (btn && isAutoClearLoginEnabled) {
        btn.classList.add('active'); // Робимо кнопку візуально активною при завантаженні
    }
});

function generateAlternativeLogin(buttonElement) {
    const resultItem = buttonElement.closest('.result-item');
    const loginSpan = resultItem.querySelector('span');
    
    // Визначаємо тип: компанія чи людина
    const isCompany = resultItem.dataset.isCompany === 'true';

    let newLogin = '';

    if (isCompany) {
        // === СТРАТЕГІЯ ДЛЯ КОМПАНІЙ (ФОП, ТОВ...) ===
        const baseLogin = resultItem.dataset.baseLogin;
        let counter = parseInt(resultItem.dataset.suffixCounter || '1', 10);
        counter++;
        newLogin = baseLogin + counter;
        resultItem.dataset.suffixCounter = counter;

    } else {
        // === СТРАТЕГІЯ ДЛЯ ЛЮДЕЙ ===
        const surname = resultItem.dataset.surname;
        const nameInitial = resultItem.dataset.nameInitial;
        const patronymicFull = resultItem.dataset.patronymicFull;
        
        let currentPatrIndex = parseInt(resultItem.dataset.patrIndex || '1', 10);

        if (currentPatrIndex < patronymicFull.length) {
            currentPatrIndex++; 
            const patronymicPart = patronymicFull.substring(0, currentPatrIndex);
            newLogin = surname + nameInitial + patronymicPart;
            
            resultItem.dataset.patrIndex = currentPatrIndex;
        } else {
            let counter = parseInt(resultItem.dataset.overflowCounter || '1', 10);
            counter++;
            newLogin = surname + nameInitial + patronymicFull + counter;
            resultItem.dataset.overflowCounter = counter;
        }
    }
    
    // Оновлюємо текст і глобальну змінну
    loginSpan.textContent = newLogin;
    lastGeneratedLogin = newLogin;

    // Очищуємо поле вводу ТІЛЬКИ якщо ввімкнено тумблер
    if (isAutoClearLoginEnabled) {
        document.getElementById('fullNameInput').value = '';
    }

    // === НОВЕ: ПОВІДОМЛЕННЯ ТА АНІМАЦІЯ ===
    
    // 1. Показуємо спливаюче повідомлення
    showNotification(`Новий варіант: ${newLogin}`, 'success');

    // 2. Анімуємо іконку (крутимо її)
    const icon = buttonElement.querySelector('i');
    icon.style.transition = 'transform 0.4s ease';
    icon.style.transform = 'rotate(360deg)';
    
    // Скидаємо анімацію через 0.4 секунди, щоб можна було крутити знову
    setTimeout(() => {
        icon.style.transition = 'none';
        icon.style.transform = 'rotate(0deg)';
    }, 400);
}

function showCopyCheckmark(button, duration = 1500) {
    if (!button) return;
    const icon = button.querySelector('i');
    if (!icon) return;

    if (!button.dataset.origIconClass) {
        button.dataset.origIconClass = icon.className;
    }

    clearTimeout(button._copyTimer);
    button.disabled = true;
    icon.className = 'fa-solid fa-check';
    button.classList.add('copied');

    button._copyTimer = setTimeout(() => {
        icon.className = button.dataset.origIconClass || 'fa-solid fa-copy';
        button.classList.remove('copied');
        button.disabled = false;
        button._copyTimer = null;
    }, duration);
}
	
	function copyLogin(button) {
    const resultItem = button.closest('.result-item');
    const loginText = resultItem.querySelector('span').textContent;
    // Отримуємо ім'я для історії
    const originalName = resultItem.querySelector('.original-name')?.textContent || 'Вручну';

    navigator.clipboard.writeText(loginText).then(() => {
        showCopyCheckmark(button, 1500);
        showNotification(`Логін скопійовано: ${loginText}`, 'success');

        // === ДОДАЄМО В ІСТОРІЮ ===
        addToHistory(loginText, originalName);

        // Очищуємо поле вводу ТІЛЬКИ якщо ввімкнено тумблер
        if (isAutoClearLoginEnabled) {
            document.getElementById('fullNameInput').value = '';
        }

        document.querySelectorAll('.config-login-input').forEach(input => {
            input.value = loginText;
        });
    }).catch(err => {
        console.error('Помилка:', err);
        showNotification('Помилка копіювання!', 'error');
    });
}

function generateLogins() {
    const fullNameInput = document.getElementById('fullNameInput');
    const fullNames = fullNameInput.value.trim();
    const resultsContainer = document.getElementById('results-container');
    
    lastGeneratedLogin = '';

    // Якщо поле пусте — плавно видаляємо всі елементи, що зараз на екрані
    if (!fullNames) {
        const activeChildren = Array.from(resultsContainer.children).filter(c => !c.classList.contains('removing'));
        activeChildren.forEach(child => {
            child.classList.add('removing'); // Запускаємо CSS-анімацію зникнення
            setTimeout(() => {
                if (child.parentNode) child.remove(); // Видаляємо з HTML через 150 мілісекунд
            }, 150);
        });
        return;
    }

    const lines = fullNames.split('\n');
    
    const companyRegex = /(^|\s)(фоп|тов|тзов|пп|ат|прат|пат|ват|зат|тдв|кб|го|гс|кп|дп|фг|сфг|осбб|жбк|бф|нвп|зош|нвк|днз|црл)(\s|$)/i;
    const strictCompanyKeyword = /^(фоп|тов|тзов|пп|ат|прат|пат|ват|зат|тдв|кб|го|гс|кп|дп|фг|сфг|осбб|жбк|бф|нвп|зош|нвк|днз|црл)$/i;

    // --- ЕТАП 1: ЗБИРАЄМО НОВІ ДАНІ ---
    const parsedData = [];

    lines.forEach(line => {
        const fullName = line.trim();
        if (fullName === '') return;

        // Валідація
        if (/^[\d\s]+$/.test(fullName)) {
            parsedData.push({ type: 'error', message: 'Вхідні дані не можуть бути лише цифрами!' });
            return;
        }
        if (/[a-z]/i.test(fullName)) {
            parsedData.push({ type: 'error', message: 'Транслітерація лише з української мови.<br>Можливо в тексті присутні латинські літери.' });
            return;
        }

        const items = [];
        const pushItem = (login, typeLabel, dataset, originalFullName) => {
            if (login) items.push({ login, typeLabel, dataset, originalFullName });
        };

        const parts = fullName.split(/\s+/).filter(p => p.length > 0);
        const isCompany = companyRegex.test(fullName.toLowerCase()) || parts.length > 3 || /\d/.test(fullName) || /["“”«»]/.test(fullName);
        
        if (isCompany) {
            let loginFull = transliterate(fullName).replace(/[^a-z0-9]/g, '');
            pushItem(loginFull, 'Повний', { isCompany: 'true', baseLogin: loginFull, suffixCounter: '1' }, fullName);

            let abbrLogin = '';
            parts.forEach(part => {
                let cleanPart = part.replace(/[^a-zA-Zа-яА-ЯіїєґІЇЄҐ0-9]/g, '');
                if (!cleanPart) return; 
                if (strictCompanyKeyword.test(cleanPart) || /\d/.test(cleanPart)) {
                    abbrLogin += transliterate(cleanPart).replace(/[^a-z0-9]/g, '');
                } else {
                    abbrLogin += transliterate(cleanPart.charAt(0)).replace(/[^a-z0-9]/g, '');
                }
            });
            if (abbrLogin && abbrLogin !== loginFull) pushItem(abbrLogin, 'Скорочений', { isCompany: 'true', baseLogin: abbrLogin, suffixCounter: '1' }, fullName);
        } else {
            if (parts.length < 3) {
                let loginFull = parts.map(part => transliterate(part)).join('').replace(/[^a-z0-9]/g, '');
                pushItem(loginFull, 'Повний', { isCompany: 'true', baseLogin: loginFull, suffixCounter: '1' }, fullName);
                
                let loginAbbr = parts.map(part => {
                    let cleanPart = part.replace(/[^a-zA-Zа-яА-ЯіїєґІЇЄҐ0-9]/g, '');
                    return cleanPart ? transliterate(cleanPart.charAt(0)) : '';
                }).join('').replace(/[^a-z0-9]/g, '');
                if (loginAbbr && loginAbbr !== loginFull) pushItem(loginAbbr, 'Скорочений', { isCompany: 'true', baseLogin: loginAbbr, suffixCounter: '1' }, fullName);
            } else {
                let surname = transliterate(parts[0]).replace(/[^a-z0-9]/g, '');
                let nameFull = transliterate(parts[1]).replace(/[^a-z0-9]/g, '');
                let patronymicFull = transliterate(parts[2]).replace(/[^a-z0-9]/g, '');
                let nameInitial = nameFull.charAt(0);
                let patronymicInitial = patronymicFull.charAt(0);

                let loginStandard = surname + nameInitial + patronymicInitial;
                pushItem(loginStandard, 'Прізвище + ініціали', { isCompany: 'false', surname: surname, nameInitial: nameInitial, patronymicFull: patronymicFull, patrIndex: '1' }, fullName);

                let loginFullVariant = surname + nameFull + patronymicFull;
                pushItem(loginFullVariant, 'Повний', { isCompany: 'true', baseLogin: loginFullVariant, suffixCounter: '1' }, fullName);
            }
        }

        if (items.length > 0) parsedData.push({ type: 'group', items });
    });

    // --- ЕТАП 2: МАЛЮЄМО І ВИДАЛЯЄМО З АНІМАЦІЄЮ ---
    
    // Беремо тільки ті групи, які зараз активні (не в процесі зникнення)
    const existingNodes = Array.from(resultsContainer.children).filter(c => !c.classList.contains('removing'));
    
    parsedData.forEach((data, index) => {
        let node = existingNodes[index];
        
        if (data.type === 'error') {
            if (!node || !node.classList.contains('error-item')) {
                const newNode = document.createElement('div');
                newNode.className = 'result-item error-item';
                newNode.innerHTML = `<span style="color: #dc3545; font-weight: bold; font-size: 1em; text-align: center">${data.message}</span>`;
                if (node) resultsContainer.replaceChild(newNode, node);
                else resultsContainer.appendChild(newNode);
                existingNodes[index] = newNode;
            } else {
                const span = node.querySelector('span');
                if (span.innerHTML !== data.message) span.innerHTML = data.message;
            }
        } else if (data.type === 'group') {
            if (!node || !node.classList.contains('result-group')) {
                const newNode = document.createElement('div');
                newNode.className = 'result-group';
                if (node) resultsContainer.replaceChild(newNode, node);
                else resultsContainer.appendChild(newNode);
                node = newNode;
                existingNodes[index] = node;
            }
            
            // Беремо картки логінів всередині групи (ігноруючи ті, що зникають)
            const existingItems = Array.from(node.children).filter(c => !c.classList.contains('removing'));
            
            data.items.forEach((itemData, itemIndex) => {
                let itemNode = existingItems[itemIndex];
                if (!itemNode) {
                    itemNode = document.createElement('div');
                    itemNode.className = 'result-item';
                    itemNode.innerHTML = `
                        <div class="result-type-badge">${itemData.typeLabel}</div>
                        <span class="login-text">${itemData.login}</span>
                        <div class="original-name" title="${itemData.originalFullName}">${itemData.originalFullName}</div>
                        <div class="actions-wrapper">
                            <button class="regenerate-login-btn" onclick="generateAlternativeLogin(this)" title="Згенерувати наступний варіант">
                                <i class="fas fa-sync-alt"></i>
                            </button>
                            <button class="copy-login-btn" onclick="copyLogin(this)" title="Копіювати логін">
                                <i class="fas fa-copy"></i>
                            </button>
                        </div>
                    `;
                    for (const key in itemData.dataset) itemNode.dataset[key] = itemData.dataset[key];
                    node.appendChild(itemNode);
                } else {
                    const loginTextNode = itemNode.querySelector('.login-text');
                    const badgeNode = itemNode.querySelector('.result-type-badge');
                    const originalNameNode = itemNode.querySelector('.original-name');
                    
                    if (loginTextNode.textContent !== itemData.login) loginTextNode.textContent = itemData.login;
                    if (badgeNode.textContent !== itemData.typeLabel) badgeNode.textContent = itemData.typeLabel;
                    if (originalNameNode.textContent !== itemData.originalFullName) {
                        originalNameNode.textContent = itemData.originalFullName;
                        originalNameNode.title = itemData.originalFullName;
                    }
                    for (const key in itemData.dataset) {
                        if (itemNode.dataset[key] !== itemData.dataset[key]) itemNode.dataset[key] = itemData.dataset[key];
                    }
                }
                if (!lastGeneratedLogin) lastGeneratedLogin = itemData.login;
            });
            
            // ПЛАВНЕ ВИДАЛЕННЯ ЗАЙВИХ КАРТОК (Якщо ви стерли частину тексту)
            for (let i = data.items.length; i < existingItems.length; i++) {
                const itemToRemove = existingItems[i];
                itemToRemove.classList.add('removing');
                setTimeout(() => { if (itemToRemove.parentNode) itemToRemove.remove(); }, 150);
            }
        }
    });

    // ПЛАВНЕ ВИДАЛЕННЯ ЗАЙВИХ ГРУП (Якщо ви стерли цілий рядок)
    for (let i = parsedData.length; i < existingNodes.length; i++) {
        const groupToRemove = existingNodes[i];
        groupToRemove.classList.add('removing');
        setTimeout(() => { if (groupToRemove.parentNode) groupToRemove.remove(); }, 150);
    }
    
    // Скрол догори
    const scrollCard = document.querySelector('.login-generator-container .content-card');
    if (scrollCard) scrollCard.scrollTop = 0;
}

    function getCorrectDayWord(number) {
        if (number === 0) return "днів";
        let lastTwoDigits = number % 100;
        let lastDigit = number % 10;
        if (lastTwoDigits >= 11 && lastTwoDigits <= 19) return "днів";
        if (lastDigit === 1) return "день";
        if (lastDigit >= 2 && lastDigit <= 4) return "дні";
        return "днів";
    }

    function formatDate(date) {
        const year = date.getFullYear();
        const month = String(date.getMonth() + 1).padStart(2, '0');
        const day = String(date.getDate()).padStart(2, '0');
        return `${year}-${month}-${day}`;
    }
	
	function formatTime(date) {
    const hours = String(date.getHours()).padStart(2, '0');
    const minutes = String(date.getMinutes()).padStart(2, '0');
    return `${hours}:${minutes}`;
}

function areDatesInDefaultState() {
        const startDateInput = document.getElementById('start-date').value;
        const startTimeInput = document.getElementById('start-time').value;
        const endDateInput = document.getElementById('end-date').value;
        const endTimeInput = document.getElementById('end-time').value;

        // Обчислюємо, якими мають бути стандартні дати "прямо зараз"
        const today = new Date();
        const tomorrow = new Date(today);
        tomorrow.setDate(today.getDate() + 1);

        const defaultStartDate = formatDate(today); // Використовуємо вашу функцію
        const defaultEndDate = formatDate(tomorrow); // Використовуємо вашу функцію
        const defaultTime = "00:00";

        // Повертаємо true, якщо ВСІ поточні значення збігаються зі стандартними
        return (
            startDateInput === defaultStartDate &&
            startTimeInput === defaultTime &&
            endDateInput === defaultEndDate &&
            endTimeInput === defaultTime
        );
    }
    
    function setDatesToTodayAndTomorrowAtMidnight() {
        const today = new Date();
        const tomorrow = new Date(today);
        tomorrow.setDate(today.getDate() + 1);
        document.getElementById('start-date').value = formatDate(today);
        document.getElementById('start-time').value = "00:00"; 
        document.getElementById('end-date').value = formatDate(tomorrow);
        document.getElementById('end-time').value = "00:00"; 
    }
    
    function resetDatesOnTimerEnd() {
    document.getElementById('auto-reset-button').classList.remove('timer-running'); 
    setDatesToTodayAndTomorrowAtMidnight();
    calculateDifference();
}

    function startResetTimer() {
    if (!isAutoResetEnabled) return;

    const button = document.getElementById('auto-reset-button');

    if (areDatesInDefaultState()) {
        button.classList.remove('timer-running');
        return;
    }

    const progressRing = button.querySelector('.progress-ring-fg');
    
    button.classList.remove('timer-running');
    void button.offsetWidth;

    progressRing.addEventListener('transitionend', resetDatesOnTimerEnd, { once: true });
    button.classList.add('timer-running');
}
    
    function handleInputAndTimer() {
    if (isAutoResetEnabled) startResetTimer(); 
    calculateDifference();
}
    
    function handleAutoResetToggle() {
        const button = document.getElementById('auto-reset-button');
        isAutoResetEnabled = !isAutoResetEnabled; // Інвертуємо стан
        
        button.classList.toggle('active', isAutoResetEnabled);
        localStorage.setItem('autoResetEnabled', isAutoResetEnabled);

        if (isAutoResetEnabled) {
            // Якщо увімкнули - запускаємо таймер
            startResetTimer();
        } else {
            // Якщо вимкнули - гарантовано зупиняємо таймер, анімацію І СКАСОВУЄМО ПОДІЮ
            const progressRing = button.querySelector('.progress-ring-fg');
            
            // 1. Скасовуємо "прослуховувач", який чекає на завершення анімації
            progressRing.removeEventListener('transitionend', resetDatesOnTimerEnd);
            
            // 2. Зупиняємо саму анімацію
            button.classList.remove('timer-running');
        }
    }

    function loadAutoResetState() {
    const savedState = localStorage.getItem('autoResetEnabled');
    const button = document.getElementById('auto-reset-button');
    
    isAutoResetEnabled = savedState === 'true';
    
    button.classList.toggle('active', isAutoResetEnabled);

    button.addEventListener('click', handleAutoResetToggle);
}

    function calculateDifference() {
    const startDateInput = document.getElementById('start-date').value;
    const startTimeInput = document.getElementById('start-time').value; 
    const endDateValue = document.getElementById('end-date').value;
    const endTimeValue = document.getElementById('end-time').value; 
    const resultDisplay = document.getElementById('result-display');

    if (!startDateInput || !endDateValue || !startTimeInput || !endTimeValue) {
        resultDisplay.innerHTML = 'Оберіть дві дати та час для розрахунку.';
        return;
    }

    const startDate = new Date(`${startDateInput}T${startTimeInput}:00`);
    const endDate = new Date(`${endDateValue}T${endTimeValue}:00`); 

    if (startDate > endDate) {
        resultDisplay.innerHTML = '<span style="color: red;">Початкова дата та час не можуть бути пізнішими за Кінцеву.</span>';
        return;
    }
    
    const diffTime = endDate.getTime() - startDate.getTime();
    
    // 1. Години та хвилини
    const totalHours = Math.floor(diffTime / 3600000);
    const totalMinutesRemainder = Math.floor((diffTime % 3600000) / 60000);
    let totalHoursText = `${totalHours} год.`;
    if (totalMinutesRemainder > 0) totalHoursText += ` та ${totalMinutesRemainder} хв.`;
    
    // 2. Базова кількість днів (фізична)
    let totalDaysInclusive = Math.round(diffTime / 86400000);
    
    let tempStartDate = new Date(startDate);
    let tempEndDate = new Date(endDate);
    const startTotalMinutes = tempStartDate.getHours() * 60 + tempStartDate.getMinutes();
    const endTotalMinutes = tempEndDate.getHours() * 60 + tempEndDate.getMinutes();
    
    if (endTotalMinutes < startTotalMinutes) tempEndDate.setDate(tempEndDate.getDate() - 1);
    
    // === СИНХРОНІЗУЄМО +1 ДЕНЬ ДЛЯ ОБОХ ЗНАЧЕНЬ ===
    let shouldAddInclusiveDay = (endTotalMinutes >= startTotalMinutes && diffTime > 0);
    if (shouldAddInclusiveDay) {
        totalDaysInclusive++; // Тепер "Всього днів" ТЕЖ отримує +1 день!
    }

    const dayWord = getCorrectDayWord(totalDaysInclusive);
    
    // Якщо дати однакові (той самий день)
    if (tempStartDate.toDateString() === tempEndDate.toDateString() && diffTime > 0) {
        let durationText = `${totalHours} год. та ${totalMinutesRemainder} хв.`;
        resultDisplay.innerHTML = `
            <span class="total-hours-text">Загальний час: <b>${totalHoursText}</b></span><br>
            <span class="duration-text">Календарний термін: <b>${durationText}</b></span><br>
            <span class="total-days-text">Всього днів (включно): <b>${totalDaysInclusive} ${dayWord}.</b></span>
        `;
        return;
    }

    // 3. Розрахунок календарного терміну (роки, місяці, дні)
    let years = tempEndDate.getFullYear() - tempStartDate.getFullYear();
    let months = tempEndDate.getMonth() - tempStartDate.getMonth();
    let days = tempEndDate.getDate() - tempStartDate.getDate();

    const isEndEndOfMonth = tempEndDate.getDate() === new Date(tempEndDate.getFullYear(), tempEndDate.getMonth() + 1, 0).getDate();

    if (days < 0) {
        if (isEndEndOfMonth && tempStartDate.getDate() >= tempEndDate.getDate()) {
            days = 0; 
        } else {
            months--;
            days += new Date(tempEndDate.getFullYear(), tempEndDate.getMonth(), 0).getDate();
        }
    }
    
    if (months < 0) {
        years--;
        months += 12;
    }

    // Додаємо +1 день до календарного терміну
    if (shouldAddInclusiveDay && !(years === 0 && months === 0 && days === 0)) {
        days++;
    }
    
    if (days >= new Date(tempStartDate.getFullYear(), tempStartDate.getMonth() + 1, 0).getDate()) {
        days = 0;
        months++;
        if (months >= 12) {
            months = 0;
            years++;
        }
    }
    
    let parts = [];
    if (years > 0) parts.push(`${years} р.`);
    if (months > 0) parts.push(`${months} міс.`);
    if (days > 0 || parts.length === 0) parts.push(`${days} дн.`);
    
    let durationText = parts.join(' ');
    if (durationText === '') durationText = '0 дн.';
    
    // 4. Фінальний вивід
    resultDisplay.innerHTML = `
        <span class="total-hours-text">Загальний час: <b>${totalHoursText}</b></span><br>
        <span class="duration-text">Календарний термін: <b>${durationText}</b></span><br>
        <span class="total-days-text">Всього днів (включно): <b>${totalDaysInclusive} ${dayWord}.</b></span>
    `;
}
    
let COMMANDS = { gpon: [], epon: [], bdcom: [] };
    // === РОЗУМНИЙ ПАРСЕР КОМАНД ===
let lastCommandsText = null;

function parseCommandsText(text) {
    if (text === lastCommandsText) return false; // нічого не змінилось
    lastCommandsText = text;

    let currentType = null;
    let lastCommand = null;
    const lines = text.split('\n');

    COMMANDS = { gpon: [], epon: [], bdcom: [] };

    lines.forEach(line => {
        line = line.trim();

        if (!line || line.startsWith('#')) return;

        const sectionMatch = line.match(/^\[(.*)\]$/);
        if (sectionMatch) {
            currentType = sectionMatch[1].toLowerCase();
            if (!COMMANDS[currentType]) COMMANDS[currentType] = [];
            lastCommand = null;
            return;
        }

        if (!currentType) return;

        const isSub = line.startsWith('>');
        let isAlwaysExpanded = false;
        let actualLine = line;

        if (isSub) {
            actualLine = line.substring(1).trim();
        } else if (line.startsWith('*')) {
            isAlwaysExpanded = true;
            actualLine = line.substring(1).trim();
        }

        let splitIndex = actualLine.indexOf('::');
        let cmdText, cmdDesc;

        if (splitIndex !== -1) {
            cmdText = actualLine.substring(0, splitIndex).trim();
            cmdDesc = actualLine.substring(splitIndex + 2).trim();
        } else {
            cmdText = actualLine;
            cmdDesc = "";
        }

        const cmdObj = { command: cmdText, description: cmdDesc, alwaysExpanded: isAlwaysExpanded };

        if (isSub && lastCommand) {
            if (!lastCommand.subCommands) lastCommand.subCommands = [];
            lastCommand.subCommands.push(cmdObj);
        } else {
            cmdObj.subCommands = [];
            COMMANDS[currentType].push(cmdObj);
            lastCommand = cmdObj;
        }
    });

    return true;
}

function loadCommandsFromFile() {
    if (lastCommandsText === null) {
        try {
            const cached = localStorage.getItem('cachedCommandsText');
            if (cached && cached.trim()) parseCommandsText(cached);
        } catch (e) {}
    }

    return fetch('commands.txt?v=' + Date.now(), { cache: 'no-store' })
        .then(response => {
            if (!response.ok) throw new Error("Файл команд не знайдено");
            return response.text();
        })
        .then(text => {
            if (!parseCommandsText(text)) return;
            try { localStorage.setItem('cachedCommandsText', text); } catch (e) {}

            const activeTab = localStorage.getItem('activeTab');
            if (activeTab === 'gpon-commands') {
                displayCommands(getActiveDeviceType());
            } else {
                const out = document.getElementById('command-output');
                if (out) out.innerHTML = '';
            }
        })
        .catch(err => {
            console.error("Помилка завантаження команд:", err);
            if (lastCommandsText !== null) return;
            document.getElementById('command-output').innerHTML =
                '<p style="text-align: center; color: #dc3545; padding: 20px;">Не вдалося завантажити файл commands.txt</p>';
        });
}
    
    function displayCommands(deviceType) {
    const commandOutput = document.getElementById('command-output');
    commandOutput.innerHTML = ''; 
    const commands = COMMANDS[deviceType] || [];
    
    const mainContainer = document.querySelector('.container[data-content="gpon-commands"]');
    const isExpanded = commands.length > 15; 

    if (mainContainer) {
        if (isExpanded) {
            mainContainer.classList.add('expanded-layout');
            // Додаємо спеціальний клас для CSS-колонок
            commandOutput.classList.add('two-columns');
        } else {
            mainContainer.classList.remove('expanded-layout');
            commandOutput.classList.remove('two-columns');
        }
    }

    if (commands.length === 0) {
        if (lastCommandsText === null) {
            commandOutput.innerHTML = '';
            return;
        }
        commandOutput.innerHTML = '<p style="text-align: center; color: #888; padding: 20px;">Команди для цього типу обладнання ще не додано.</p>';
        return;
    }

    commands.forEach((item) => {
        if (!item.command && !item.description) return;

        const hasSubCommands = item.subCommands && item.subCommands.length > 0;
        const isAlwaysExpanded = item.alwaysExpanded; // === НОВЕ ===

        const commandDiv = document.createElement('div');
        commandDiv.classList.add('command-item');
        commandDiv.setAttribute('data-command', item.command); 
        
        if (hasSubCommands) {
            commandDiv.classList.add('has-subcommands');
            // === НОВЕ: Логіка підказок та класів для статичних заголовків ===
            if (isAlwaysExpanded) {
                commandDiv.classList.add('static-header');
                commandDiv.title = "";
            } else {
                commandDiv.title = "Натисніть на рядок, щоб розгорнути список. Натисніть на текст команди, щоб скопіювати.";
            }
        }

        const commandTextSpan = document.createElement('span');
        commandTextSpan.classList.add('command-text');
        commandTextSpan.textContent = item.command;
        
        const commandDescriptionSpan = document.createElement('span');
        commandDescriptionSpan.classList.add('command-description');
        commandDescriptionSpan.textContent = item.description;

        commandDiv.appendChild(commandTextSpan);
        commandDiv.appendChild(commandDescriptionSpan);

        let subListDiv = null;

        if (hasSubCommands) {
            // === НОВЕ: Додаємо стрілочку ТІЛЬКИ якщо список згортається ===
            if (!isAlwaysExpanded) {
                const chevron = document.createElement('i');
                chevron.className = 'fas fa-chevron-down chevron-icon';
                commandDiv.appendChild(chevron);
            }

            subListDiv = document.createElement('div');
            subListDiv.className = 'sub-command-list';
            
            // === НОВЕ: Клас для постійно відкритого списку ===
            if (isAlwaysExpanded) {
                subListDiv.classList.add('always-open');
            }

            item.subCommands.forEach(subItem => {
                const subDiv = document.createElement('div');
                subDiv.className = 'sub-command-item';
                
                subDiv.innerHTML = `
                    <span class="command-text" style="font-family: 'Fira Code', monospace; font-weight: 600;">${subItem.command}</span>
                    <span class="command-description" style="font-size: 0.9em; color: #888;">${subItem.description}</span>
                `;
                
                subDiv.addEventListener('click', (e) => {
                    e.stopPropagation(); 
                    copyCommandToClipboard(subItem.command);
                });
                
                subListDiv.appendChild(subDiv);
            });

            commandTextSpan.addEventListener('click', (e) => {
                e.stopPropagation();
                copyCommandToClipboard(item.command);
            });

            // Обробник кліку для всього рядка
            if (!isAlwaysExpanded) {
                // Якщо це звичайний список - клік розгортає/згортає його
                commandDiv.addEventListener('click', (e) => {
                    const isExpandedState = commandDiv.classList.toggle('expanded');
                    subListDiv.classList.toggle('open', isExpandedState);

                    if (isExpandedState) {
                        setTimeout(() => {
                            subListDiv.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
                        }, 250);
                    } else {
                        setTimeout(() => {
                            commandDiv.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
                        }, 250);
                    }
                });
            } else {
                // === ВИПРАВЛЕННЯ: Якщо це статичний заголовок, клік в БУДЬ-ЯКЕ МІСЦЕ рядка копіює команду ===
                commandDiv.addEventListener('click', () => {
                    copyCommandToClipboard(item.command);
                });
            }

        } else {
            commandDiv.addEventListener('click', () => {
                copyCommandToClipboard(item.command);
            });
        }

        const groupWrapper = document.createElement('div');
        groupWrapper.className = 'command-group-wrapper';
        
        groupWrapper.appendChild(commandDiv);
        if (subListDiv) {
            groupWrapper.appendChild(subListDiv);
        }

        commandOutput.appendChild(groupWrapper);
    });
}

    // Функція копіювання залишається без змін (з попереднього кроку)
    async function copyCommandToClipboard(text) {
        if (!text) return;
        try {
            await navigator.clipboard.writeText(text);
            showNotification(`Команда скопійована: ${text}`, 'success');
        } catch (err) {
            console.error('Не вдалося скопіювати команду: ', err);
            showNotification('Помилка копіювання. Спробуйте вручну.', 'error');
        }
    }

// === СПОВІЩЕННЯ (TOAST) ===
const NOTIFICATION_DURATIONS = { success: 2200, info: 2200, warning: 3000, error: 4000 };
const NOTIFICATION_TYPES = Object.keys(NOTIFICATION_DURATIONS);
let notificationHideTimer = null;
let notificationLastKey = null;   // "тип|текст" поточного сповіщення
let notificationRepeat = 1;       // скільки разів підряд показано однакове

function showNotification(message, type = 'info', duration) {
    const notification = document.getElementById('notification');
    if (!notification) return;

    if (!NOTIFICATION_TYPES.includes(type)) type = 'info';
    const ms = duration || NOTIFICATION_DURATIONS[type];
    const key = type + '|' + message;
    const wasVisible = notification.classList.contains('show');

    // Те саме сповіщення підряд — лічильник ×N, інакше рахуємо спочатку
    if (wasVisible && key === notificationLastKey) {
        notificationRepeat = Math.min(notificationRepeat + 1, 99);
    } else {
        notificationRepeat = 1;
    }
    notificationLastKey = key;

    // Скасовуємо старий таймер, щоб він не сховав нове сповіщення
    clearTimeout(notificationHideTimer);

    // Тип
    notification.classList.remove(...NOTIFICATION_TYPES);
    notification.classList.add(type);

    // Доступність (скрінрідери)
    if (!notification.hasAttribute('role')) {
        notification.setAttribute('role', 'status');
        notification.setAttribute('aria-live', 'polite');
        notification.setAttribute('aria-atomic', 'true');
    }

    // Вміст перебудовуємо щоразу, щоб текст і лічильник завжди були актуальні
    notification.textContent = '';

    const text = document.createElement('span');
    text.className = 'notification__text';
    text.textContent = message;
    notification.appendChild(text);

    if (notificationRepeat > 1) {
        const count = document.createElement('span');
        count.className = 'notification__count';
        count.textContent = '×' + notificationRepeat;
        notification.appendChild(count);
    }

    notification.classList.add('show');

    // Легкий "поштовх", якщо сповіщення вже було на екрані
    if (wasVisible && notification.animate) {
        notification.animate([
            { transform: 'translate(-50%, 0) scale(1)' },
            { transform: 'translate(-50%, -3px) scale(1.04)' },
            { transform: 'translate(-50%, 0) scale(1)' }
        ], { duration: 220, easing: 'ease-out' });
    }

    notificationHideTimer = setTimeout(() => {
        notification.classList.remove('show');
        notificationLastKey = null;
        notificationRepeat = 1;
    }, ms);
}
    
function initDraggableAndResizable(element) {
    if (typeof interact === 'undefined') return;

    interact(element).unset();

    // Реальний коефіцієнт масштабування (враховує body { zoom: 0.85 })
    function getZoom(el) {
        const w = el.offsetWidth;
        const z = w ? el.getBoundingClientRect().width / w : 1;
        return (z && isFinite(z) && z > 0) ? z : 1;
    }

    interact(element).resizable({
        edges: { left: false, right: true, bottom: true, top: false },
        listeners: {
            start(event) {
                event.target.setAttribute('draggable', 'false');
                event.target.classList.add('is-resizing');
            },
            move(event) {
                let target = event.target;
                const zoom = getZoom(target);

                // Переводимо візуальні пікселі в CSS-пікселі
                let newWidth = event.rect.width / zoom;
                let newHeight = event.rect.height / zoom;

                if (!newWidth || isNaN(newWidth) || newWidth < 100) return;
                if (!newHeight || isNaN(newHeight) || newHeight < 50) return;

                const parent = target.parentElement;
                if (parent) {
                    const maxAllowedWidth = parent.clientWidth - 20;
                    if (newWidth > maxAllowedWidth) {
                        newWidth = maxAllowedWidth;
                    }
                }

                target.style.width = Math.round(newWidth) + 'px';
                target.style.height = Math.round(newHeight) + 'px';
            },
            end(event) {
                let target = event.target;
                target.classList.remove('is-resizing');
                target.setAttribute('draggable', 'false');

                try {
                    renderLineMarkers(target);
                    saveTemplates();
                } catch (err) {
                    console.error("Помилка збереження після ресайзу:", err);
                }
            }
        },
        modifiers: [
            interact.modifiers.restrictSize({
                // min/max теж у візуальних пікселях, тому множимо на zoom
                min: () => {
                    const z = getZoom(element);
                    return { width: 430 * z, height: 90 * z };
                },
                max: () => {
                    const z = getZoom(element);
                    return { width: 2000 * z, height: 2000 * z };
                }
            }),
            interact.modifiers.restrictEdges({
                outer: 'parent'
            })
        ],
        inertia: false
    });
}

    // --- ПОЧАТОК НОВОЇ, ПОКРАЩЕНОЇ СИСТЕМИ ЗАКЛАДОК ---

    /**
     * Розраховує схожість двох рядків за алгоритмом Левенштейна.
     * Повертає значення від 0 (зовсім різні) до 1 (ідентичні).
     */
    function similarity(s1, s2) {
        let longer = s1;
        let shorter = s2;
        if (s1.length < s2.length) {
            longer = s2;
            shorter = s1;
        }
        let longerLength = longer.length;
        if (longerLength === 0) {
            return 1.0;
        }
        return (longerLength - editDistance(longer, shorter)) / parseFloat(longerLength);
    }

    function editDistance(s1, s2) {
        s1 = s1.toLowerCase();
        s2 = s2.toLowerCase();

        const costs = [];
        for (let i = 0; i <= s1.length; i++) {
            let lastValue = i;
            for (let j = 0; j <= s2.length; j++) {
                if (i === 0) {
                    costs[j] = j;
                } else {
                    if (j > 0) {
                        let newValue = costs[j - 1];
                        if (s1.charAt(i - 1) !== s2.charAt(j - 1)) {
                            newValue = Math.min(Math.min(newValue, lastValue), costs[j]) + 1;
                        }
                        costs[j - 1] = lastValue;
                        lastValue = newValue;
                    }
                }
            }
            if (i > 0) {
                costs[s2.length] = lastValue;
            }
        }
        return costs[s2.length];
    }
    
    /**
     * Оновлює позиції закладок після зміни тексту.
     * Ця функція прив'язує закладки до контенту, а не до номера рядка.
     */
    function updateBookmarksOnTextChange(fieldGroup) {
    const textarea = fieldGroup.querySelector('textarea');
    const oldBookmarksData = JSON.parse(fieldGroup.dataset.bookmarks || '[]');
    
    if (oldBookmarksData.length === 0) return;

    const newLines = textarea.value.split('\n');
    const newBookmarks = [];

    oldBookmarksData.forEach(oldBookmark => {
        const oldContent = oldBookmark.content || "";
        const trimmedOld = oldContent.trim();

        // --- Якщо старий рядок стерто повністю — не переносимо закладку ---
        if (!trimmedOld.length) return;

        let newIndex = -1;

        // 1️⃣ Швидка перевірка на старому місці (залишаємо навіть якщо залишилась 1 літера)
        if (oldBookmark.lineNumber <= newLines.length) {
            const currentLine = newLines[oldBookmark.lineNumber - 1] || "";
            if (currentLine.trim() === trimmedOld || currentLine.startsWith(trimmedOld.slice(0, 1))) {
                newIndex = oldBookmark.lineNumber - 1;
            }
        }

        // 2️⃣ Якщо не знайдено — шукаємо точний збіг
        if (newIndex === -1) {
            newIndex = newLines.findIndex(line => line.trim() === trimmedOld);
        }

        // 3️⃣ "Розумний" пошук схожого рядка, але уникаємо випадкових збігів на "end" або схожих коротких словах
        if (newIndex === -1 && trimmedOld.length > 2) {
            let bestMatch = { index: -1, score: 0.65 }; 
            for (let i = 0; i < newLines.length; i++) {
                const line = newLines[i];
                if (line.trim().length < 2) continue;
                const score = similarity(trimmedOld, line.trim());
                if (score > bestMatch.score) {
                    bestMatch.score = score;
                    bestMatch.index = i;
                }
            }
            if (bestMatch.index !== -1) {
                newIndex = bestMatch.index;
            }
        }

        if (newIndex !== -1) {
            newBookmarks.push({
                lineNumber: newIndex + 1,
                content: newLines[newIndex]
            });
        }
    });

    // Унікалізація
    const uniqueBookmarks = Array.from(new Map(newBookmarks.map(item => [item.lineNumber, item])).values());

    fieldGroup.dataset.bookmarks = JSON.stringify(uniqueBookmarks);
    renderLineMarkers(fieldGroup);
    saveTemplates();
}
   
// --- НОВІ ФУНКЦІЇ ДЛЯ ПІДСВІТКИ СЛІВ ---

    function escapeHtml(text) {
    if (text == null) return ""; // Захист від null або undefined
    return String(text)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#039;");
}

    function updateHighlight(textarea, highlighter) {
        const text = textarea.value;
        const selectionStart = textarea.selectionStart;
        const selectionEnd = textarea.selectionEnd;

        if (selectionStart === selectionEnd) {
            highlighter.innerHTML = escapeHtml(text) + '\n';
            return;
        }

        // 1. Обрізаємо пробіли
        const selectedText = text.substring(selectionStart, selectionEnd).trim();

        // 2. Перевірка довжини (мінімум 2 символи)
        if (selectedText.length < 2 || selectedText.length > 50) { 
            highlighter.innerHTML = escapeHtml(text) + '\n';
            return;
        }

        const escapedSelectedText = selectedText.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        
        // 3. Визначаємо типи символів
        const wordChars = "a-zA-Z0-9_а-яА-ЯіїєґІЇЄҐ";
        const isDigitsOnly = /^\d+$/.test(selectedText); // Чи це тільки цифри?
        const isPureWord = new RegExp(`^[${wordChars}]+$`).test(selectedText); // Чи це букви/цифри?

        let regex;

        if (isDigitsOnly) {
            // === ЛОГІКА ДЛЯ ЧИСЕЛ (50, 100, 192) ===
            // Шукаємо число, якщо зліва і справа НЕМАЄ іншої ЦИФРИ.
            // Це дозволяє: "50M", "Vlan50", "10G".
            // Це забороняє: "50" всередині "2500".
            regex = new RegExp(`(?<!\\d)(${escapedSelectedText})(?!\\d)`, 'gi');
        } 
        else if (isPureWord) {
            // === ЛОГІКА ДЛЯ СЛІВ (тест, admin) ===
            // Шукаємо слово, якщо зліва і справа НЕМАЄ БУКВИ або ЦИФРИ.
            // Це забороняє: "те" всередині "тест".
            regex = new RegExp(`(?<![${wordChars}])(${escapedSelectedText})(?![${wordChars}])`, 'gi');
        } 
        else {
            // === ЛОГІКА ДЛЯ СПЕЦСИМВОЛІВ (0/1, mac-address) ===
            // Шукаємо точний збіг всюди.
            regex = new RegExp(`(${escapedSelectedText})`, 'gi');
        }
        
        const highlightedText = escapeHtml(text).replace(regex, (match) => `<mark>${match}</mark>`);

        highlighter.innerHTML = highlightedText + '\n';
    }
	
// === ФУНКЦІЯ ЦЕНТРУВАННЯ АКТИВНОГО ЕЛЕМЕНТА В DROPDOWN ===
function centerActiveDropdownItem(dropdownNode) {
    const list = dropdownNode.querySelector('.speed-dropdown-list');
    const activeItem = list.querySelector('.speed-dropdown-item.active');

    if (list && activeItem) {
        // Використовуємо 0 мс. Браузер встигне застосувати клас .open (display: block),
        // але ще не встигне відмалювати кадр на екрані, тому миттєвий скрол буде непомітним.
        setTimeout(() => {
            const listHeight = list.clientHeight;
            const itemTop = activeItem.offsetTop;
            const itemHeight = activeItem.clientHeight;

            const scrollPos = itemTop - (listHeight / 2) + (itemHeight / 2);

            // Миттєво встановлюємо позицію без анімації
            list.scrollTop = scrollPos; 
        }, 0); 
    }
}

    function createTemplateField(data = {}) {
    const {
        name = '', content = '', 
        width = '430px', height = '90px',
        bookmarks = [],
        lastGeneratedConfig = '', lastConfigStart = -1, lastConfigEnd = -1,
        ponOnuMode = false, replaceMode = true,
        showSignalMode = false,
        onuMode = '', switchMode = false,
        isSearchOpen = false,
        isConfigOpen = false, 
        id = generateUUID(), 
        updatedAt = Date.now()
    } = data;

    const container = document.getElementById('templates-grid-wrapper'); 
    const fieldGroup = document.createElement('div');
    fieldGroup.className = 'template-field-group';
    
    // ДОДАНО: Змінна для зберігання останнього поля, де був курсор
    let lastFocusedElement = null;
    
    // 2. ДОДАНО: ЗАХИСТ ВІД "ПРИВИДА" (Перевірка коректності розмірів)
    // Якщо розмір прийшов без 'px' або це дивне число - ставимо стандарт
    const safeWidth = (width && String(width).includes('px')) ? width : '430px';
    const safeHeight = (height && String(height).includes('px')) ? height : '120px';

    fieldGroup.style.width = safeWidth;
    fieldGroup.style.height = safeHeight;
    
    // Відновлення закладок
    let modernBookmarks = [];
    if (bookmarks.length > 0) {
        const lines = (content || '').split('\n');
        if (typeof bookmarks[0] === 'number') { 
            bookmarks.forEach(lineNumber => {
                if (lineNumber > 0 && lineNumber <= lines.length) {
                    modernBookmarks.push({ lineNumber: lineNumber, content: lines[lineNumber - 1] });
                }
            });
        } else { 
            modernBookmarks = bookmarks;
        }
    }
    fieldGroup.dataset.bookmarks = JSON.stringify(modernBookmarks);

        fieldGroup.dataset.id = id;
    fieldGroup.dataset.updatedAt = updatedAt;

    fieldGroup.dataset.lastGeneratedConfig = lastGeneratedConfig;
fieldGroup.dataset.lastConfigStart     = lastConfigStart;
fieldGroup.dataset.lastConfigEnd       = lastConfigEnd;
fieldGroup.dataset.ponOnuMode          = ponOnuMode;
fieldGroup.dataset.replaceMode         = replaceMode;
fieldGroup.dataset.showSignalMode      = showSignalMode;
fieldGroup.dataset.onuMode             = onuMode || (switchMode ? 'SWITCH' : 'REG');
    
          
    const headerDiv = document.createElement('div');
    headerDiv.className = 'template-header';
    
    // ======== ПОЧАТОК НОВОГО НАТИВНОГО ПЕРЕТЯГУВАННЯ ========
    const dragHandle = document.createElement('div');
    dragHandle.className = 'drag-handle';
    dragHandle.innerHTML = '<i class="fa-solid fa-grip"></i>';
    dragHandle.title = 'Потягніть, щоб перемістити шаблон';
    
    // 1. ЗА ЗАМОВЧУВАННЯМ ПЕРЕТЯГУВАННЯ ВИМКНЕНО
    // Це гарантує, що текст всередині textarea перетягуватиметься стандартно
    fieldGroup.setAttribute('draggable', 'false');

    // 2. Вмикаємо перетягування ТІЛЬКИ коли затисли ЛІВУ кнопку миші на ручці
    dragHandle.addEventListener('mousedown', (e) => {
        if (e.button === 0) { 
            fieldGroup.setAttribute('draggable', 'true');
        }
    });

    // 3. Вимикаємо, якщо просто клікнули і відпустили
    dragHandle.addEventListener('mouseup', () => {
        fieldGroup.setAttribute('draggable', 'false');
    });

    // 4. Вимикаємо, якщо мишка зійшла з ручки (захист від залипання)
    dragHandle.addEventListener('mouseleave', () => {
        if (!window.draggedTemplate) {
            fieldGroup.setAttribute('draggable', 'false');
        }
    });

    fieldGroup.addEventListener('dragstart', function(e) {
        // Якщо перетягування увімкнене (тобто ми затисли ручку)
        if (this.getAttribute('draggable') === 'true') {
            e.dataTransfer.effectAllowed = 'move';
            window.draggedTemplate = this;
            
            // Створюємо порожню "заглушку"
            window.dragPlaceholder = document.createElement('div');
            window.dragPlaceholder.className = 'template-drag-placeholder';
            
            const rect = this.getBoundingClientRect();
            window.dragPlaceholder.style.width = rect.width + 'px';
            window.dragPlaceholder.style.height = rect.height + 'px';

            setTimeout(() => {
                this.classList.add('is-dragging');
                this.parentNode.insertBefore(window.dragPlaceholder, this);
            }, 0);
        }
    });

    fieldGroup.addEventListener('dragend', function() {
        this.classList.remove('is-dragging');
        
        // ОБОВ'ЯЗКОВО знову вимикаємо перетягування після того, як відпустили шаблон!
        this.setAttribute('draggable', 'false');
        
        if (window.dragPlaceholder && window.dragPlaceholder.parentNode) {
            window.dragPlaceholder.parentNode.replaceChild(this, window.dragPlaceholder);
        }
        
        window.draggedTemplate = null;
        window.dragPlaceholder = null;
        
        saveTemplates();
    });
    // ======== КІНЕЦЬ НОВОГО НАТИВНОГО ПЕРЕТЯГУВАННЯ ========
    
    const nameInput = document.createElement('input');
    nameInput.type = 'text';
    nameInput.className = 'template-name-input';
    nameInput.placeholder = 'Назва шаблону';
    nameInput.value = name;
    nameInput.oninput = saveTemplates;
    
    const actionsDiv = document.createElement('div');
    actionsDiv.className = 'template-actions';
    
    // --- КНОПКИ ---
    
    const copyButton = document.createElement('button');
    copyButton.innerHTML = '<i class="fa-solid fa-copy"></i>';
    copyButton.title = 'Копіювати текст';
    copyButton.className = 'copy-template-btn';
            copyButton.onclick = () => {
        // === ЗМІНЕНО: кнопка працює тільки з головним textarea шаблону ===
        const target = fieldGroup.querySelector('textarea');
        if (!target) return;

        const hasSelection = target.selectionStart !== target.selectionEnd;
        const textToCopy = hasSelection
            ? target.value.substring(target.selectionStart, target.selectionEnd)
            : target.value;

        if (!textToCopy.trim()) return; 
        navigator.clipboard.writeText(textToCopy).then(() => {
            showCopyCheckmark(copyButton, 1500);
        }).catch(err => console.error('Error:', err));
    };
    
    // --- СПІЛЬНА ФУНКЦІЯ ДЛЯ ВСТАВКИ (Розумна) ---
    const insertTextIntoTarget = (targetText) => {
        const target = (lastFocusedElement && document.body.contains(lastFocusedElement)) 
            ? lastFocusedElement 
            : fieldGroup.querySelector('textarea');
            
        const start = target.selectionStart || 0;
        const end = target.selectionEnd || 0;
        const text = target.value;
        const selectedText = text.substring(start, end);

        // ЯКЩО ЦЕ ГОЛОВНЕ ТЕКСТОВЕ ПОЛЕ
        if (target.tagName === 'TEXTAREA') {
            const savedScrollTop = target.scrollTop;
            if (start !== end && selectedText.length > 0) {
                const escapeRegExp = (string) => string.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                const regex = new RegExp(escapeRegExp(selectedText), 'g');
                target.value = text.replace(regex, targetText);
                showNotification(`Замінено всі: ${selectedText} ➔ ${targetText}`, 'success');
                target.setSelectionRange(start, start + targetText.length);
            } else {
                target.value = text.substring(0, start) + targetText + text.substring(end);
                const newCursorPos = start + targetText.length;
                target.setSelectionRange(newCursorPos, newCursorPos);
            }

            target.focus({ preventScroll: true });
            target.scrollTop = savedScrollTop;
            const highlighter = fieldGroup.querySelector('.highlighter-backdrop');
            updateHighlight(target, highlighter); 
            updateBookmarksOnTextChange(fieldGroup);
            saveTemplates();
        } 
        // ЯКЩО ЦЕ ІНПУТ (Логін, Порт, Пошук тощо)
        else {
            target.value = text.substring(0, start) + targetText + text.substring(end);
            const newCursorPos = start + targetText.length;
            target.focus();
            target.setSelectionRange(newCursorPos, newCursorPos);
            
            // Запускаємо подію 'input', щоб спрацювали автоформатування (напр. порту)
            target.dispatchEvent(new Event('input', { bubbles: true }));
        }
    };

    // --- 1. КНОПКА ВСТАВКИ ТІЛЬКИ ЗГЕНЕРОВАНОГО ЛОГІНА ---
    const pasteLoginButton = document.createElement('button');
    pasteLoginButton.innerHTML = '<i class="fa-solid fa-user-tag"></i>'; 
    pasteLoginButton.title = 'Вставити згенерований логін';
    pasteLoginButton.className = 'paste-login-btn';
    pasteLoginButton.onclick = () => {
        let targetText = ''; 
        const history = JSON.parse(localStorage.getItem('loginHistory') || '[]');
        if (history.length > 0) {
            targetText = history[0].login;
        } else if (lastGeneratedLogin) {
            targetText = lastGeneratedLogin;
        }

        if (!targetText) {
            showNotification('Немає згенерованого логіна для вставки!', 'warning');
            return;
        }
        insertTextIntoTarget(targetText);
    };

    // --- 2. КНОПКА ЗВИЧАЙНОЇ ВСТАВКИ З БУФЕРА ОБМІНУ ---
    const pasteClipboardButton = document.createElement('button');
    pasteClipboardButton.innerHTML = '<i class="fa-solid fa-paste"></i>';
    pasteClipboardButton.title = 'Вставити';
    pasteClipboardButton.className = 'paste-clipboard-btn';
    pasteClipboardButton.onclick = async () => {
        let targetText = '';
        try {
            const clipText = await navigator.clipboard.readText();
            if (clipText && clipText.trim() !== '') targetText = clipText.trim();
        } catch (err) {
            console.warn("Немає доступу до буфера обміну");
        }
        if (!targetText) {
            showNotification('Буфер обміну порожній або недоступний!', 'warning');
            return;
        }
        insertTextIntoTarget(targetText);
    };

    const clearButton = document.createElement('button');
    clearButton.innerHTML = '<i class="fas fa-eraser"></i>';
    clearButton.title = 'Очистити текст';
    clearButton.className = 'clear-template-btn';
    clearButton.onclick = () => {
        if (confirm('Очистити вміст?')) {
            const textarea = fieldGroup.querySelector('textarea');
            const highlighter = fieldGroup.querySelector('.highlighter-backdrop');
            textarea.value = '';
            highlighter.innerHTML = '';
            fieldGroup.dataset.bookmarks = '[]';
            renderLineMarkers(fieldGroup);
            saveTemplates();
        }
    };

   // === КНОПКА ПОШУКУ (НЕЗАЛЕЖНА) ===
    const searchToggleButton = document.createElement('button');
    searchToggleButton.className = 'search-template-btn';
    searchToggleButton.innerHTML = '<i class="fa-solid fa-magnifying-glass"></i>';
    searchToggleButton.title = 'Пошук і заміна тексту';
    
    searchToggleButton.onclick = (e) => {
        e.stopPropagation(); 
        
        const panel = fieldGroup.querySelector('.template-search-bar');
        const isActive = panel.classList.contains('active');

        if (isActive) {
            panel.classList.remove('active');
            fieldGroup.dataset.isSearchOpen = 'false'; // Записуємо закриття
        } else {
            const configPanel = fieldGroup.querySelector('.template-config-bar');
            if (configPanel) {
                configPanel.classList.remove('active');
                fieldGroup.dataset.isConfigOpen = 'false'; // Закриваємо генератор
            }
            
            panel.classList.add('active');
            fieldGroup.dataset.isSearchOpen = 'true'; // Записуємо відкриття
            
            setTimeout(() => {
                const input = panel.querySelector('.input-find');
                if (input) input.focus();
            }, 50);
        }
        
        fieldGroup.dataset.updatedAt = Date.now();
        saveTemplates(); 
    };

    // === КНОПКА ГЕНЕРАТОРА КОНФІГІВ ===
    const configToggleButton = document.createElement('button');
    configToggleButton.className = 'config-template-btn';
    configToggleButton.innerHTML = '<i class="fa-solid fa-server"></i>';
    configToggleButton.title = 'Генератор конфігурацій ОНУ';

// ========================================================
    // === ПАНЕЛЬ ГЕНЕРАТОРА КОНФІГІВ (ПОЧАТОК БЛОКУ) ===
    // ========================================================
    const configPanel = document.createElement('div');
    configPanel.className = 'template-config-bar'; 
    
    const storageKey = 'cfg_inputs_' + id;
    const savedInputs = JSON.parse(localStorage.getItem(storageKey) || '{}');

    let isReplaceMode    = savedInputs.replaceMode !== undefined ? savedInputs.replaceMode : true;
    let isPonOnuMode     = Boolean(savedInputs.ponOnuMode);
    let isShowSignalMode = Boolean(savedInputs.showSignalMode);

    // НОВА ЛОГІКА: Єдиний стан режиму ОНУ
    let currentOnuMode = savedInputs.onuMode || 'REG';
    let isRegMode = (currentOnuMode === 'REG');
    let isSwitchMode = (currentOnuMode === 'SWITCH');

    // Генеруємо унікальний ID для списку, щоб шаблони не конфліктували
    let selectedOltObj = null;
let selectedOltSource = null;
let lastConfirmedOltName = null;

   configPanel.innerHTML = `
        <div class="config-rows-wrapper">
            
            <!-- 1 РЯДОК: Логін, OLT -->
            <div class="config-row">
                <div class="login-dropdown-wrapper">
    <span class="input-emoji">👤</span>
    <input type="text" class="config-login-input has-emoji" placeholder="Login, ПІБ або назва компанії" title="Введіть згенерований логін або ПІБ українською" autocomplete="off">
                    
                    <div class="config-login-actions">
                        <button type="button" class="config-login-regen-btn" title="Згенерувати наступний варіант">
                            <i class="fa-solid fa-arrows-spin"></i>
                        </button>
                        <button type="button" class="config-login-copy-btn" title="Копіювати логін">
                            <i class="fa-solid fa-copy"></i>
                        </button>
                    </div>
                    
                    <div class="login-dropdown-list"></div>
                </div>

                <div class="olt-dropdown-wrapper">
    <span class="input-emoji">🔎</span>
    <input type="text" class="config-olt-select has-emoji" placeholder="Пошук OLT..." autocomplete="off" title="Почніть вводити назву OLT">
    <i class="fa-solid fa-chevron-down olt-dropdown-arrow"></i>
    <div class="olt-dropdown-list"></div>
</div>
            </div>

            <!-- 2 РЯДОК: SN/MAC, Порт, VLAN, Швидкість -->
            <div class="config-row">
                <div class="config-field config-field--sn">
    <span class="input-emoji">🏷️</span>
    <input type="text" class="config-sn-input has-emoji" placeholder="SN / MAC" title="Серійний номер або MAC" autocomplete="off">
</div>
<div class="config-field config-field--port">
    <span class="input-emoji">🔌</span>
    <input type="text" class="config-port-input has-emoji" placeholder="Port" title="Port (напр. 1/1/1:11)" autocomplete="off">
</div>
<div class="config-field config-field--vlan">
    <span class="input-emoji">🖧</span>
    <input type="text" class="config-vlan-input has-emoji" placeholder="VLAN" title="VLAN (Залиште порожнім, щоб не міняти)" autocomplete="off">
</div>
                
                <div class="speed-dropdown config-speed-dropdown" data-value="100M" title="Швидкість">
                    <button type="button" class="speed-dropdown-toggle">
                    <span class="speed-dropdown-emoji">⚡</span>
                        <span class="speed-dropdown-value">100M</span>
                        <i class="fa-solid fa-chevron-down speed-dropdown-arrow"></i>
                    </button>
                    <div class="speed-dropdown-list">
                        <div class="speed-dropdown-item" data-value="10M">10M</div>
                        <div class="speed-dropdown-item" data-value="20M">20M</div>
                        <div class="speed-dropdown-item" data-value="30M">30M</div>
                        <div class="speed-dropdown-item" data-value="40M">40M</div>
                        <div class="speed-dropdown-item" data-value="50M">50M</div>
                        <div class="speed-dropdown-item" data-value="60M">60M</div>
                        <div class="speed-dropdown-item active" data-value="100M">100M</div>
                        <div class="speed-dropdown-item" data-value="200M">200M</div>
                        <div class="speed-dropdown-item" data-value="300M">300M</div>
                        <div class="speed-dropdown-item" data-value="500M">500M</div>
                        <div class="speed-dropdown-item" data-value="1G">1G</div>
                    </div>
                </div>
            </div>
            
            <!-- 3-4 РЯДОК: Перемикачі зверху, дії (Очистити + Згенерувати) знизу -->
            <div class="config-actions-group">
                <div class="config-row">
                    <button type="button" class="config-onu-mode-btn" title="Режим (Реєстрація або Заміна ону)"><i class="fa-solid fa-user-plus"></i><span class="onu-mode-label">Реєстр</span></button>

                    <button type="button" class="config-replace-mode-btn active" title="Заміняти попередньо доданий конфіг на новий">
                        <i class="fa-solid fa-arrows-rotate"></i>
                        <span>Перезапис</span>
                    </button>

                    <button type="button" class="config-pon-onu-btn" title="Додати Pon-onu до конфігу">
                        <i class="fa-solid fa-wave-square"></i>
                        <span>Pon-onu</span>
                    </button>

                    <button type="button" class="config-show-signal-btn" title="Зберегти та показати сигнал (додати Write та Pon-power)">
                        <i class="fa-solid fa-signal"></i>
                        <span>Сигнал</span>
                    </button>
                </div>

                <div class="config-row">
                    <button type="button" class="config-clear-fields-btn" title="Очистити поля (Login, OLT, SN, Port, Vlan)">
                        <i class="fa-solid fa-broom"></i>
                        <span>Очистити</span>
                    </button>
                    
                    <!-- Кнопка генерації -->
                    <button type="button" class="config-generate-btn" title="Згенерувати конфіг">
                        <i class="fa-solid fa-code"></i>
                        <span>Згенерувати</span>
                    </button>
                </div>
            </div>
    `;

    configPanel.addEventListener('mousedown', (e) => e.stopPropagation());

    
    function saveInputsLocally() {
        const dataToSave = {
            login: configPanel.querySelector('.config-login-input')?.value || '',
            originalName: savedOriginalName || '',
            olt: configPanel.querySelector('.config-olt-select')?.value || '',
            sn: configPanel.querySelector('.config-sn-input')?.value || '',
            port: configPanel.querySelector('.config-port-input')?.value || '',
            vlan: configPanel.querySelector('.config-vlan-input')?.value || '',
            speed: configPanel.querySelector('.config-speed-dropdown')?.dataset.value || '100M',
            onuMode: currentOnuMode,
            replaceMode: isReplaceMode,
            ponOnuMode: isPonOnuMode,
            showSignalMode: isShowSignalMode
        };
        localStorage.setItem(storageKey, JSON.stringify(dataToSave));
    }

    // === РОЗУМНЕ ПОЛЕ ЛОГІНА (АВТОГЕНЕРАЦІЯ З ПІБ) ===
    const loginInputBox = configPanel.querySelector('.config-login-input');
    const loginDropdownList = configPanel.querySelector('.login-dropdown-list');

    const loginActionsWrapper = configPanel.querySelector('.config-login-actions');
    const btnConfigRegen = configPanel.querySelector('.config-login-regen-btn');
    const btnConfigCopy = configPanel.querySelector('.config-login-copy-btn');

    const cyrillicRegex = /[а-яА-ЯіїєґІЇЄҐёЁ]/;
    let savedVariants = [];
    let savedOriginalName = '';

    function renderLoginVariants(variants, originalFullName) {
        if (!variants || variants.length === 0) {
            loginDropdownList.classList.remove('open');
            return;
        }

        loginDropdownList.innerHTML = '';

        const header = document.createElement('div');
        header.className = 'olt-group-header';
        header.textContent = 'Варіант логіна';
        loginDropdownList.appendChild(header);

        const currentVal = loginInputBox.value.trim();

        variants.forEach(variant => {
            const item = document.createElement('div');
            item.className = 'olt-dropdown-item variant-dropdown-item';
            if (currentVal === variant.login) {
                item.classList.add('active');
            }

            item.innerHTML = `
                <span class="variant-login-text" title="${escapeHtml(variant.login)}">${escapeHtml(variant.login)}</span>
                <span class="variant-badge">${escapeHtml(variant.label)}</span>
            `;

            item.addEventListener('mousedown', (evt) => {
                evt.preventDefault();

                savedOriginalName = originalFullName;
                savedVariants = variants;

                loginInputBox.value = variant.login;
                setTimeout(() => {
                    loginDropdownList.classList.remove('open');
                }, 250);

                // === ПІДГОТОВКА ДЛЯ КНОПКИ РЕГЕНЕРАЦІЇ ===
                const companyRegex = /(^|\s)(фоп|тов|тзов|пп|ат|прат|пат|ват|зат|тдв|кб|го|гс|кп|дп|фг|сфг|осбб|жбк|бф|нвп|зош|нвк|днз|црл)(\s|$)/i;
                const parts = originalFullName.split(/\s+/).filter(p => p.length > 0);
                const isCompany = companyRegex.test(originalFullName.toLowerCase()) || parts.length > 3 || /\d/.test(originalFullName) || /["“”«»]/.test(originalFullName);

                loginInputBox.dataset.isCompany = isCompany;
                loginInputBox.dataset.originalName = originalFullName;

                if (isCompany) {
                    loginInputBox.dataset.baseLogin = variant.login;
                    loginInputBox.dataset.suffixCounter = '1';
                } else {
                    loginInputBox.dataset.surname = transliterate(parts[0] || '').replace(/[^a-z0-9]/g, '');
                    loginInputBox.dataset.nameInitial = parts[1] ? transliterate(parts[1].charAt(0)).replace(/[^a-z0-9]/g, '') : '';
                    loginInputBox.dataset.patronymicFull = parts[2] ? transliterate(parts[2]).replace(/[^a-z0-9]/g, '') : '';
                    loginInputBox.dataset.patrIndex = '1';
                    loginInputBox.dataset.overflowCounter = '0';
                }

                // Показуємо блок з обома кнопками
                if (loginActionsWrapper) {
                    loginActionsWrapper.classList.add('visible');
                    loginInputBox.classList.add('has-actions');
                }

                lastGeneratedLogin = variant.login;
                addToHistory(variant.login, originalFullName);

                navigator.clipboard.writeText(variant.login).then(() => {
                    showNotification(`Згенеровано та скопійовано: ${variant.login}`, 'success');
                }).catch(() => {
                    showNotification(`Згенеровано: ${variant.login}`, 'success');
                });

                saveInputsLocally();
            });

            loginDropdownList.appendChild(item);
        });

        // Показуємо оригінальне ПІБ внизу, лише коли логін уже вибрано (в полі не кирилиця)
        if (originalFullName && !cyrillicRegex.test(loginInputBox.value)) {
            const originHeader = document.createElement('div');
            originHeader.className = 'olt-group-header';
            originHeader.textContent = 'Згенеровано з';
            loginDropdownList.appendChild(originHeader);

            const originRow = document.createElement('div');
            originRow.className = 'login-origin-row';
            originRow.title = originalFullName;

            const originText = document.createElement('span');
            originText.className = 'login-origin-text';
            originText.textContent = originalFullName;

            const originCopyBtn = document.createElement('button');
            originCopyBtn.type = 'button';
            originCopyBtn.className = 'config-login-copy-btn';
            originCopyBtn.title = 'Копіювати ПІБ';
            originCopyBtn.innerHTML = '<i class="fa-solid fa-copy"></i>';

            originRow.addEventListener('mousedown', (evt) => {
                evt.preventDefault();
                navigator.clipboard.writeText(originalFullName).then(() => {
                    showCopyCheckmark(originCopyBtn, 1500);
                    showNotification(`ПІБ скопійовано: ${originalFullName}`, 'success');
                    setTimeout(() => {
                        loginDropdownList.classList.remove('open');
                    }, 550);
                }).catch(() => {
                    showNotification('Помилка копіювання!', 'error');
                });
            });

            originRow.appendChild(originText);
            originRow.appendChild(originCopyBtn);
            loginDropdownList.appendChild(originRow);
        }

        loginDropdownList.classList.add('open');
    }

    loginInputBox.addEventListener('input', (e) => {
        const val = e.target.value;

        if (loginActionsWrapper) {
            loginActionsWrapper.classList.remove('visible');
            loginInputBox.classList.remove('has-actions');
        }

        if (cyrillicRegex.test(val)) {
            const trimmed = val.trim();
            const variants = getLoginVariants(trimmed);
            savedVariants = [];
            savedOriginalName = '';
            renderLoginVariants(variants, trimmed);
        } else {
            // Користувач стер або змінив логін вручну — скидаємо збережені варіанти
            savedVariants = [];
            savedOriginalName = '';
            loginDropdownList.classList.remove('open');
            e.target.value = val.replace(/[^a-zA-Z0-9_-]/g, '');
        }
    });

    loginInputBox.addEventListener('click', () => {
        const val = loginInputBox.value.trim();
        if (cyrillicRegex.test(val)) {
            renderLoginVariants(getLoginVariants(val), val);
        } else if (savedVariants.length > 0 && val !== '') {
            renderLoginVariants(savedVariants, savedOriginalName);
        }
    });

    loginInputBox.addEventListener('blur', () => {
        setTimeout(() => loginDropdownList.classList.remove('open'), 150);
    });

    // === ЛОГІКА КЛИКУ ПО КНОПЦІ РЕГЕНЕРАЦІЇ ===
    if (btnConfigRegen) {
        btnConfigRegen.addEventListener('click', (e) => {
            e.preventDefault();

            // Крутимо іконку
            const icon = btnConfigRegen.querySelector('i');
            icon.style.transition = 'transform 0.4s ease';
            const currentRot = parseInt(btnConfigRegen.dataset.rot || '0', 10) + 360;
            icon.style.transform = `rotate(${currentRot}deg)`;
            btnConfigRegen.dataset.rot = currentRot;

            const isCompany = loginInputBox.dataset.isCompany === 'true';
            let newLogin = '';

            if (isCompany) {
                const baseLogin = loginInputBox.dataset.baseLogin;
                let counter = parseInt(loginInputBox.dataset.suffixCounter || '1', 10);
                counter++;
                newLogin = baseLogin + counter;
                loginInputBox.dataset.suffixCounter = counter;
            } else {
                const surname = loginInputBox.dataset.surname;
                const nameInitial = loginInputBox.dataset.nameInitial;
                const patronymicFull = loginInputBox.dataset.patronymicFull;
                let currentPatrIndex = parseInt(loginInputBox.dataset.patrIndex || '1', 10);

                if (currentPatrIndex < patronymicFull.length) {
                    currentPatrIndex++;
                    const patronymicPart = patronymicFull.substring(0, currentPatrIndex);
                    newLogin = surname + nameInitial + patronymicPart;
                    loginInputBox.dataset.patrIndex = currentPatrIndex;
                } else {
                    let counter = parseInt(loginInputBox.dataset.overflowCounter || '0', 10);
                    counter++;
                    newLogin = surname + nameInitial + patronymicFull + counter;
                    loginInputBox.dataset.overflowCounter = counter;
                }
            }

            loginInputBox.value = newLogin;
            lastGeneratedLogin = newLogin;
            
            addToHistory(newLogin, loginInputBox.dataset.originalName);

// Додаємо автокопіювання для кнопки регенерації
navigator.clipboard.writeText(newLogin).then(() => {
    showNotification(`Новий варіант згенеровано і скопійовано: ${newLogin}`, 'success');
}).catch(() => {
    showNotification(`Новий варіант: ${newLogin}`);
});

saveInputsLocally();
        });
    }

   // === ЛОГІКА КЛІКУ ПО КНОПЦІ КОПІЮВАННЯ ЛОГІНА ===
    if (btnConfigCopy) {
        btnConfigCopy.addEventListener('click', (e) => {
            e.preventDefault();
            const textToCopy = loginInputBox.value.trim();
            if (!textToCopy) return;

            navigator.clipboard.writeText(textToCopy).then(() => {
                showCopyCheckmark(btnConfigCopy, 1500);
                showNotification(`Логін скопійовано: ${textToCopy}`, 'success');
            }).catch(err => {
                console.error('Помилка копіювання:', err);
                showNotification('Помилка копіювання!', 'error');
            });
        });
    }

    // === РОЗУМНЕ АВТОФОРМАТУВАННЯ ПОРТУ ===
// Формат: 1/slot(1-99)/port(1-99):onu(1-999)
const portInputBox = configPanel.querySelector('.config-port-input');
portInputBox.addEventListener('input', (e) => {
    const input = e.target;
    let val = input.value;
    const isDeleting = e.inputType === 'deleteContentBackward' || e.inputType === 'deleteContentForward';

    // 1. ЗАПАМ'ЯТОВУЄМО ПОЗИЦІЮ КУРСОРУ
    let cursorPosition = input.selectionStart;
    let oldLength = val.length;

    // 2. КОНВЕРТУЄМО РОЗДІЛЬНИКИ (пробіл, кома, крапка, дефіс, backslash)
    //    → "/" якщо слешів < 2, інакше → ":"
    if (/[ .,\-\\]/.test(val)) {
        const slashCount = (val.match(/\//g) || []).length;
        val = val.replace(/[ .,\-\\]/g, slashCount < 2 ? '/' : ':');
    }

    // 3. ЗАЛИШАЄМО ТІЛЬКИ ДОЗВОЛЕНІ СИМВОЛИ
    val = val.replace(/[^0-9/:]/g, '');
    val = val.replace(/\/+/g, '/');   // прибираємо подвійні //
    val = val.replace(/:+/g, ':');    // прибираємо подвійні ::

    // 4. ОБМЕЖУЄМО КІЛЬКІСТЬ ДВОКРАПОК (тільки одна)
    const colonParts = val.split(':');
    if (colonParts.length > 2) {
        val = colonParts[0] + ':' + colonParts.slice(1).join('');
    }

    // 5. РОЗБИВАЄМО ТА ОБМЕЖУЄМО КОЖЕН СЕГМЕНТ
    //    shelf(1 цифра) / slot(2 цифри) / port(2 цифри) : onu(3 цифри)
    const [beforeColon, afterColon] = val.split(':');
    const segments = beforeColon.split('/');

    if (segments[0] !== undefined) segments[0] = segments[0].slice(0, 1); // shelf: макс 1
    if (segments[1] !== undefined) segments[1] = segments[1].slice(0, 2); // slot:  макс 2
    if (segments[2] !== undefined) segments[2] = segments[2].slice(0, 2); // port:  макс 2
    if (segments.length > 3) segments.splice(3); // не більше 3 частин до ":"

    val = segments.join('/');
    if (afterColon !== undefined) {
        val += ':' + afterColon.replace(/[^0-9]/g, '').slice(0, 3); // onu: макс 3
    }

    // 6. АВТО-ДОДАЄМО РОЗДІЛЬНИКИ ПО СЕГМЕНТАХ
if (!isDeleting) {
    const seg = val.split(':')[0].split('/');

    // Shelf: 1 цифра → авто "/"   (напр. "1" → "1/")
    if (seg.length === 1 && seg[0].length === 1) {
        val += '/';
    }
    // Slot: 2 цифри → авто "/"   (напр. "1/13" → "1/13/")
    else if (seg.length === 2 && seg[1].length === 2) {
        val += '/';
    }
    // Port: 2 цифри → авто ":"   (напр. "1/1/13" → "1/1/13:")
    else if (seg.length === 3 && seg[2].length === 2 && !val.includes(':')) {
        val += ':';
    }
}

    // 7. ОНОВЛЮЄМО ПОЛЕ ТА ПОВЕРТАЄМО КУРСОР
    input.value = val;
    let newCursorPos = cursorPosition + (val.length - oldLength);
    newCursorPos = Math.max(0, Math.min(newCursorPos, val.length));
    input.setSelectionRange(newCursorPos, newCursorPos);
});

/// === ЛОГІКА ВІДКРИТТЯ/ЗАКРИТТЯ ПАНЕЛІ ===
    configToggleButton.onclick = (e) => {
        e.stopPropagation();
        const isActive = configPanel.classList.contains('active');
        
        if (isActive) {
            configPanel.classList.remove('active');
            fieldGroup.dataset.isConfigOpen = 'false'; // Записуємо закриття
        } else {
            const searchBar = fieldGroup.querySelector('.template-search-bar');
            if (searchBar) {
                searchBar.classList.remove('active');
                fieldGroup.dataset.isSearchOpen = 'false'; // Закриваємо пошук
            }
            
            configPanel.classList.add('active');
            fieldGroup.dataset.isConfigOpen = 'true'; // Записуємо відкриття

            const loginInput = configPanel.querySelector('.config-login-input');
            if (!loginInput.value && lastGeneratedLogin) {
                loginInput.value = lastGeneratedLogin;
            }

            configPanel.querySelector('.config-olt-select')?._refreshScroll?.();
        }
        
        fieldGroup.dataset.updatedAt = Date.now();
        saveTemplates();
    };
    
    const oltInputNode = configPanel.querySelector('.config-olt-select');
    enableOltAutoScroll(oltInputNode)
const vlanInputNode = configPanel.querySelector('.config-vlan-input');
const oltDropdownList = configPanel.querySelector('.olt-dropdown-list');

const speedDropdownNode = configPanel.querySelector('.config-speed-dropdown');
const speedToggleBtn = speedDropdownNode.querySelector('.speed-dropdown-toggle');
const speedValueLabel = speedDropdownNode.querySelector('.speed-dropdown-value');
const speedItems = speedDropdownNode.querySelectorAll('.speed-dropdown-item');

speedToggleBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    const isOpen = speedDropdownNode.classList.toggle('open');
    if (isOpen) {
        centerActiveDropdownItem(speedDropdownNode);
    }
});

speedItems.forEach(item => {
    item.addEventListener('click', () => {
        speedItems.forEach(i => i.classList.remove('active'));
        item.classList.add('active');
        speedDropdownNode.dataset.value = item.dataset.value;
        speedValueLabel.textContent = item.textContent;
        speedDropdownNode.classList.remove('open');
        saveInputsLocally();
    });
});

document.addEventListener('click', (e) => {
    if (!speedDropdownNode.contains(e.target)) speedDropdownNode.classList.remove('open');
});

function detectTechFromSn(rawVal) {
    const val = (rawVal || '').trim();
    if (!val) return null;

    // 1. EPON (MAC): 6c68.a466.df98 або 6c:68:a4:66:df:98 або 6c-68-a4-66-df-98
    if (/^([0-9a-f]{4}\.){2}[0-9a-f]{4}$/i.test(val) || /^([0-9a-f]{2}[:-]){5}[0-9a-f]{2}$/i.test(val)) {
        return 'EPON';
    }

    // 2. GPON (SN): без роздільників, 12-16 символів (напр. FHTT6A9AB9B0)
    //    або від 8 символів із літерою поза hex (g-z)
    if (/^[a-z0-9]{12,16}$/i.test(val) || (/^[a-z0-9]{8,}$/i.test(val) && /[g-z]/i.test(val))) {
        return 'GPON';
    }

    return null;
}

// === РОЗУМНЕ ФОРМАТУВАННЯ SN / MAC ===
const snInputBox = configPanel.querySelector('.config-sn-input');
snInputBox.addEventListener('input', (e) => {
    let val = e.target.value.replace(/[^a-zA-Z0-9.:-]/g, '');
    e.target.value = val;
});

    // === ВІДНОВЛЕННЯ ПОЛІВ ПРИ ЗАВАНТАЖЕННІ (F5) ===
    if (savedInputs.login) loginInputBox.value = savedInputs.login;
    if (savedInputs.originalName && savedInputs.login) {
    savedOriginalName = savedInputs.originalName;
    savedVariants = getLoginVariants(savedOriginalName);
}
    if (savedInputs.olt) {
        oltInputNode.value = savedInputs.olt;
        lastConfirmedOltName = savedInputs.olt;
    }
    if (savedInputs.sn) snInputBox.value = savedInputs.sn;
    if (savedInputs.port) portInputBox.value = savedInputs.port;
    if (savedInputs.vlan) vlanInputNode.value = savedInputs.vlan;
    if (savedInputs.speed) {
        speedDropdownNode.dataset.value = savedInputs.speed;
        speedValueLabel.textContent = savedInputs.speed;
        speedItems.forEach(i => i.classList.toggle('active', i.dataset.value === savedInputs.speed));
    }

    // Зберігаємо локально при друкуванні в будь-якому інпуті
    let inputDebounceTimer;
    configPanel.querySelectorAll('input').forEach(input => {
        input.addEventListener('input', () => {
            clearTimeout(inputDebounceTimer);
            inputDebounceTimer = setTimeout(saveInputsLocally, 200);
        });
    });

function renderOltDropdown(filter = '') {
    const query = filter.toLowerCase().trim();
    oltDropdownList.innerHTML = '';

    const allItems = [
        ...OLT_CONFIGS.ultranet.map(o => ({ olt: o, source: 'ultranet' })),
        ...OLT_CONFIGS.energy.map(o => ({ olt: o, source: 'energy' }))
    ];

    const filtered = query
        ? allItems.filter(item => item.olt.name.toLowerCase().includes(query))
        : allItems;

    if (filtered.length === 0) {
        oltDropdownList.innerHTML = `<div class="olt-no-results">Нічого не знайдено</div>`;
        oltDropdownList.classList.add('open');
        return;
    }

    const ultranetItems = filtered.filter(i => i.source === 'ultranet');
    const energyItems  = filtered.filter(i => i.source === 'energy');

    function appendGroup(title, items) {
        if (items.length === 0) return;
        const header = document.createElement('div');
        header.className = 'olt-group-header';
        header.textContent = title;
        oltDropdownList.appendChild(header);

                items.forEach(({ olt, source }) => {
            const item = document.createElement('div');
            item.className = 'olt-dropdown-item';

            // === ДОДАНО: позначаємо поточний обраний ОЛТ ===
            const isSelected = selectedOltObj && selectedOltObj.name === olt.name && selectedOltSource === source;
            if (isSelected) {
                item.classList.add('active');
            }
            
            item.innerHTML = `<span>${olt.name}</span>`;
            
            item.addEventListener('mousedown', (e) => {
                e.preventDefault();
                
                const isDifferentOlt = (lastConfirmedOltName !== null && lastConfirmedOltName !== olt.name);

                oltInputNode.value = olt.name;
                oltInputNode._startScroll?.();
                selectedOltObj = olt;
                selectedOltSource = source;
                lastConfirmedOltName = olt.name;
                
                // 2. ВИПРАВЛЕНО: Даємо 250 мілісекунд затримки, щоб побачити красиву хвилю
                setTimeout(() => {
                    oltDropdownList.classList.remove('open');
                }, 250);
                
                vlanInputNode.placeholder = olt.defaultVlan ? `VLAN (${olt.defaultVlan})` : 'VLAN';
                saveInputsLocally();
            });
            oltDropdownList.appendChild(item);
        });
    }

    appendGroup('Ultranet', ultranetItems);
    appendGroup('ISP Energy', energyItems);
    oltDropdownList.classList.add('open');
    centerActiveOltItem();
}

// === ФУНКЦІЯ ЦЕНТРУВАННЯ ОБРАНОГО ОЛТ У СПИСКУ ===
function centerActiveOltItem() {
    const activeItem = oltDropdownList.querySelector('.olt-dropdown-item.active');
    if (activeItem) {
        setTimeout(() => {
            const listHeight = oltDropdownList.clientHeight;
            const itemTop = activeItem.offsetTop;
            const itemHeight = activeItem.clientHeight;

            const scrollPos = itemTop - (listHeight / 2) + (itemHeight / 2);
            oltDropdownList.scrollTop = scrollPos;
        }, 0);
    }
}

oltInputNode.addEventListener('input', async (e) => { // ДОДАНО async
    selectedOltObj = null;
    selectedOltSource = null;
    vlanInputNode.placeholder = 'VLAN';
    
    // ПЕРЕВІРКА: Якщо база порожня (був збій мережі при запуску) - вантажимо знову
    if (OLT_CONFIGS.ultranet.length === 0 && OLT_CONFIGS.energy.length === 0) {
        await loadOltConfigs();
    }

    renderOltDropdown(e.target.value);
});

oltInputNode.addEventListener('click', async () => {
    if (OLT_CONFIGS.ultranet.length === 0 && OLT_CONFIGS.energy.length === 0) {
        oltDropdownList.innerHTML = `<div class="olt-no-results">🔄 Завантаження бази...</div>`;
        oltDropdownList.classList.add('open');
        await loadOltConfigs();
    }
    
    // Якщо ОЛТ вже обраний — показуємо повний список, а не фільтруємо по назві
    renderOltDropdown(selectedOltObj ? '' : oltInputNode.value);
});

oltInputNode.addEventListener('blur', () => {
    setTimeout(() => oltDropdownList.classList.remove('open'), 150);
});

// === ТУМБЛЕР: РЕЖИМ ОНУ (РЕЄСТРАЦІЯ / ЗАМІНА) ===
const btnOnuMode = configPanel.querySelector('.config-onu-mode-btn');

function updateOnuModeUI() {
            const isReg = (currentOnuMode === 'REG');

    // Лейбл міняємо напряму (ripple-span всередині кнопки не чіпаємо)
    btnOnuMode.querySelector('.onu-mode-label').textContent = isReg ? 'Реєстр' : 'Заміна';

    // Нова іконка → анімація onuIconPop спрацьовує при кожному перемиканні
    const oldIcon = btnOnuMode.querySelector('i');
    const newIcon = document.createElement('i');
    newIcon.className = 'fa-solid ' + (isReg ? 'fa-user-plus' : 'fa-right-left');
    oldIcon.replaceWith(newIcon);

    btnOnuMode.classList.add('active');
    btnOnuMode.classList.toggle('is-reg', isReg);
    btnOnuMode.classList.toggle('is-switch', !isReg);
    
    // Синхронізуємо змінні для генератора
    isRegMode = (currentOnuMode === 'REG');
    isSwitchMode = (currentOnuMode === 'SWITCH');
    fieldGroup.dataset.onuMode = currentOnuMode;
    fieldGroup.dataset.id = id;
    fieldGroup.dataset.updatedAt = updatedAt;
}

btnOnuMode.addEventListener('click', (e) => {
    e.preventDefault();
    // Перемикаємо між двома станами
    currentOnuMode = (currentOnuMode === 'REG') ? 'SWITCH' : 'REG';
    updateOnuModeUI();
    saveInputsLocally();
    showNotification(currentOnuMode === 'REG' ? "Режим: РЕЄСТРАЦІЯ ОНУ" : "Режим: ПЕРЕНЕСЕННЯ (ЗАМІНА) ОНУ");
});

// Відновлюємо стан при завантаженні шаблону
updateOnuModeUI();

    // === ТУМБЛЕР: ЗАМІНА КОНФІГУ ===
    const btnReplaceMode = configPanel.querySelector('.config-replace-mode-btn');
    btnReplaceMode.addEventListener('click', (e) => {
    e.preventDefault();
    isReplaceMode = !isReplaceMode;
    btnReplaceMode.classList.toggle('active', isReplaceMode);
    fieldGroup.dataset.replaceMode = isReplaceMode;
    saveInputsLocally();
    showNotification(isReplaceMode ? "Режим: ПОВНЕ ОЧИЩЕННЯ ТА ВСТАВКА" : "Режим: ДОДАВАННЯ ДО ТЕКСТУ");
});

// === ТУМБЛЕР: PON-ONU ===
const btnPonOnu = configPanel.querySelector('.config-pon-onu-btn');
btnPonOnu.addEventListener('click', (e) => {
    e.preventDefault();
    isPonOnuMode = !isPonOnuMode;
    btnPonOnu.classList.toggle('active', isPonOnuMode);
    fieldGroup.dataset.ponOnuMode = isPonOnuMode;
    saveInputsLocally();
    showNotification(isPonOnuMode ? "Команди PON-ONU УВІМКНЕНО" : "Команди PON-ONU ВИМКНЕНО");
});

// === ТУМБЛЕР: СИГНАЛ ===
const btnShowSignal = configPanel.querySelector('.config-show-signal-btn');
btnShowSignal.addEventListener('click', (e) => {
    e.preventDefault();
    isShowSignalMode = !isShowSignalMode;
    btnShowSignal.classList.toggle('active', isShowSignalMode);
    fieldGroup.dataset.showSignalMode = isShowSignalMode;
    saveInputsLocally();
    showNotification(isShowSignalMode ? "Команди Pon-power та Write додаються" : "Команди Pon-power та Write не додаються");
});

// Відновлюємо стан після перезавантаження сторінки
btnReplaceMode.classList.toggle('active', isReplaceMode);
btnPonOnu.classList.toggle('active', isPonOnuMode);
btnShowSignal.classList.toggle('active', isShowSignalMode);

// === КНОПКА ОЧИЩЕННЯ ПОЛІВ ===
const btnClearFields = configPanel.querySelector('.config-clear-fields-btn');
btnClearFields.addEventListener('click', (e) => {
    e.preventDefault();
    
    // 1. Очищаємо поля на екрані
    loginInputBox.value = '';
    savedVariants = [];
savedOriginalName = '';
if (loginActionsWrapper) {
    loginActionsWrapper.classList.remove('visible');
    loginInputBox.classList.remove('has-actions');
}
    oltInputNode.value = '';
    snInputBox.value = '';
    portInputBox.value = '';
    vlanInputNode.value = '';
    
    selectedOltObj = null;
    selectedOltSource = null;
    lastConfirmedOltName = null;
    
    vlanInputNode.placeholder = 'VLAN';
    
    // 2. Перезаписуємо локальну пам'ять порожніми полями (щоб зберегти стан тумблерів)
    saveInputsLocally();
    
    showNotification("Поля очищено");
});

    // === ГОЛОВНА ЛОГІКА ГЕНЕРАЦІЇ ===
    const btnGenerate = configPanel.querySelector('.config-generate-btn');
btnGenerate.addEventListener('click', (e) => {
        e.preventDefault();
        const loginVal = configPanel.querySelector('.config-login-input').value.trim();
        const speedVal = configPanel.querySelector('.config-speed-dropdown').dataset.value;
        const portVal = configPanel.querySelector('.config-port-input').value.trim();
        const snVal = configPanel.querySelector('.config-sn-input').value.trim(); 
        const vlanVal = configPanel.querySelector('.config-vlan-input').value.trim();

        // === ДОДАНО: ОБОВ'ЯЗКОВІ ПОЛЯ ===
        if (!loginVal) {
            showNotification("Помилка: Введіть логін!", 'error');
            return;
        }

        if (!snVal) {
            showNotification("Помилка: Введіть SN або MAC!", 'error');
            return;
        }

        // Перевіряємо, чи введено порт і чи відповідає він формату "цифра/цифра/цифра:цифра"
        const portRegex = /^\d{1,2}\/\d{1,2}\/\d{1,2}:\d{1,3}$/;
        
        if (!portVal) {
            showNotification("Помилка: Введіть Port!", 'error');
            return;
        } else if (!portRegex.test(portVal)) {
            showNotification("Помилка: Неповний формат Port! Потрібно (X/X/X:X)", 'error');
            return;
        }
        // ================================

        if (/[а-яА-ЯіїєґІЇЄҐёЁ]/.test(loginVal)) {
            showNotification("Помилка! Логін містить кирилицю.", 'error');
            return;
        }

        // Якщо сторінку щойно оновили — шукаємо збережений OLT у базі
        if (!selectedOltObj && oltInputNode.value.trim()) {
            const typedName = oltInputNode.value.trim().toLowerCase();
            const allOlts = [...OLT_CONFIGS.ultranet, ...OLT_CONFIGS.energy];
            const matched = allOlts.find(o => o.name.toLowerCase() === typedName);
            if (matched) {
                selectedOltObj = matched;
            }
        }

        if (!selectedOltObj) {
            showNotification("Будь ласка, оберіть OLT зі списку!", 'warning');
            return;
        }

let oltObj = selectedOltObj;

if (!oltObj) {
    showNotification("OLT не знайдено в базі!", 'error');
    return;
}

        let currentTemplateName = oltObj.templateName; 

        // === АВТОВИЗНАЧЕННЯ ТЕХНОЛОГІЇ ДЛЯ MIX OLT ===
        if (oltObj.name.includes('(MIX)')) {
            const autoTech = detectTechFromSn(snVal);

            if (!autoTech) {
                showNotification("Помилка! Невірний формат SN або MAC (не вдалося визначити GPON/EPON).", 'error');
                return;
            }

            if (autoTech === 'GPON') {
                currentTemplateName = currentTemplateName.replace(/EPON/i, 'GPON');
            } else if (autoTech === 'EPON') {
                currentTemplateName = currentTemplateName.replace(/GPON/i, 'EPON');
            }
        }

        const rawTemplate = OLT_TEMPLATES[currentTemplateName];
        if (!rawTemplate) {
            showNotification(`Помилка: Шаблон "${currentTemplateName}" не знайдено! Перевірте olt_configs.txt`, 'error');
            return;
        }

        const finalVlan = vlanVal !== '' ? vlanVal : (oltObj.defaultVlan || '1');

        // Розраховуємо базовий порт і номер ОНУ
        const portBase = portVal.split(':')[0] || 'UNKNOWN_PORT';
        const onuId = portVal.split(':')[1] || 'UNKNOWN_ONU';
        const snMacVal = configPanel.querySelector('.config-sn-input').value.trim() || 'UNKNOWN_SN_MAC';

        // Визначаємо тип технології заздалегідь
        let ponType = '';
        if (currentTemplateName.toLowerCase().includes('gpon')) ponType = 'gpon';
        else if (currentTemplateName.toLowerCase().includes('epon')) ponType = 'epon';

        // 1. Створюємо префікс (Реєстрація або Заміна)
        let prependConfig = '';
        if (isRegMode && ponType && REG_TEMPLATES[ponType]) {
            prependConfig = REG_TEMPLATES[ponType]
                .replace(/{PORT}/g, portVal)
                .replace(/{PORT_BASE}/g, portBase)
                .replace(/{ONU_ID}/g, onuId)
                .replace(/{SN}/g, snMacVal)
                .replace(/{MAC}/g, snMacVal) + '\n';
        } else if (isSwitchMode && ponType && SWITCH_TEMPLATES[ponType]) {
            prependConfig = SWITCH_TEMPLATES[ponType]
                .replace(/{PORT}/g, portVal)
                .replace(/{PORT_BASE}/g, portBase)
                .replace(/{ONU_ID}/g, onuId)
                .replace(/{SN}/g, snMacVal)
                .replace(/{MAC}/g, snMacVal) + '\n';
        }

        // 2. Створюємо базовий конфіг (додаємо префікс на початок)
        let finalConfig = prependConfig + rawTemplate
            .replace(/{LOGIN}/g, loginVal || 'UNKNOWN_LOGIN')
            .replace(/{SPEED}/g, speedVal)
            .replace(/{PORT}/g, portVal || 'UNKNOWN_PORT')
            .replace(/{PORT_BASE}/g, portBase)       
            .replace(/{ONU_ID}/g, onuId)
            .replace(/{SN}/g, snMacVal) 
            .replace(/{MAC}/g, snMacVal) 
            .replace(/{VLAN}/g, finalVlan); 

        // 3. Додаємо PON-ONU, якщо тумблер увімкнений
        if (isPonOnuMode) {
            if (!portVal) {
                showNotification("Вкажіть Port для команд PON-ONU!", 'warning');
                return;
            }
            if (ponType && PON_ONU_TEMPLATES[ponType]) {
                const finalExtraConfig = PON_ONU_TEMPLATES[ponType]
                    .replace(/{PORT}/g, portVal)
                    .replace(/{PORT_BASE}/g, portBase) 
                    .replace(/{ONU_ID}/g, onuId)
                    .replace(/{VLAN}/g, finalVlan)
                    .replace(/{LOGIN}/g, loginVal || 'UNKNOWN_LOGIN')
                    .replace(/{SPEED}/g, speedVal)
                    .replace(/{SN}/g, snMacVal) 
                    .replace(/{MAC}/g, snMacVal); 
                finalConfig += '\n' + finalExtraConfig;
            }
        }

        // 4. Додаємо Сигнал, якщо тумблер увімкнений
        if (isShowSignalMode) {
            if (!portVal) {
                showNotification("Вкажіть Port для команди сигналу!", 'warning');
                return;
            }
            if (ponType && SIGNAL_TEMPLATES[ponType]) {
                const signalConfig = SIGNAL_TEMPLATES[ponType]
                    .replace(/{PORT}/g, portVal)
                    .replace(/{PORT_BASE}/g, portBase) 
                    .replace(/{ONU_ID}/g, onuId)
                    .replace(/{SN}/g, snMacVal) 
                    .replace(/{MAC}/g, snMacVal);
                finalConfig += '\n' + signalConfig; 
            }
        }

        // 3. НОВА ЛОГІКА ВСТАВКИ КОНФІГУ
        const textarea = fieldGroup.querySelector('textarea');
        const cursorStart = textarea.selectionStart;
        const cursorEnd = textarea.selectionEnd;
        let currentText = textarea.value;

        if (isReplaceMode) {
            // === РЕЖИМ ЗАМІНИ: Просто стираємо весь текст і вставляємо новий ===
            textarea.value = finalConfig;
        } else {
            // === РЕЖИМ ДОДАВАННЯ: Вставляємо там, де стоїть курсор ===
            const before = currentText.substring(0, cursorStart);
            const after = currentText.substring(cursorEnd);
            const separator = (before.length > 0 && !before.endsWith('\n')) ? '\n' : '';
            textarea.value = before + separator + finalConfig + '\n' + after;
        }

        fieldGroup.dataset.lastGeneratedConfig = finalConfig;
        fieldGroup.dataset.updatedAt = Date.now();

        const savedScroll = textarea.scrollTop;
        const highlighter = fieldGroup.querySelector('.highlighter-backdrop');
        if (highlighter) updateHighlight(textarea, highlighter);
        if (typeof updateBookmarksOnTextChange === 'function') updateBookmarksOnTextChange(fieldGroup);
        
        // Зберігаємо введені поля (SN, Port і т.д.) локально
        if (typeof saveInputsLocally === 'function') {
            saveInputsLocally();
        }

        // Безпечно зберігаємо шаблон у хмару
        try {
            saveTemplates(true);
        } catch (err) {
            console.error("Помилка збереження після генерації:", err);
        }
        
        textarea.scrollTop = savedScroll;

        // Показ сповіщення
        showNotification("Конфіг згенеровано!", 'success');
    });
    // ========================================================
    // === ПАНЕЛЬ ГЕНЕРАТОРА КОНФІГІВ (КІНЕЦЬ БЛОКУ) ===
    // ========================================================

    const deleteButton = document.createElement('button');
    deleteButton.innerHTML = '<i class="fa-solid fa-trash-can"></i>';
    deleteButton.title = 'Видалити шаблон';
    deleteButton.className = 'delete-template-btn';
    deleteButton.onclick = () => {
        if (confirm('Видалити цей шаблон?')) {
            const textarea = fieldGroup.querySelector('textarea');
            if (textarea && window.textareaObserver) {
                window.textareaObserver.unobserve(textarea);
            }
            fieldGroup.remove();
            saveTemplates();
            checkEmptyTemplatesState();
        }
    };

    const searchPanel = document.createElement('div');
    searchPanel.className = 'template-search-bar';
    
    // Запобігаємо, щоб кліки по інпутах не викликали перетягування картки
    searchPanel.addEventListener('mousedown', (e) => e.stopPropagation());

    const savedFind = localStorage.getItem('lastSearchTerm') || '';
    const savedReplace = localStorage.getItem('lastReplaceTerm') || '';
    const savedSearchSpeed = localStorage.getItem('searchSpeed') || '100M';

    searchPanel.innerHTML = `
        <div class="search-panel-columns">
            <!-- Ліва колонка: Стандартний пошук -->
            <div class="search-col-left">
                <div class="search-inputs-row">
                    <input type="text" class="input-find" placeholder="Що знайти..." value="${savedFind}">
                    <button class="swap-inputs-btn" title="Поміняти місцями">
                        <i class="fa-solid fa-right-left"></i>
                    </button>
                    <input type="text" class="input-replace" placeholder="Замінити на..." value="${savedReplace}">
                </div>
                <div class="search-buttons-row">
                <!-- Кнопка Знайти (Лупа) -->
<button class="search-cmd-btn btn-find">
    <i class="fa-solid fa-magnifying-glass"></i>Знайти
</button>

<!-- Кнопка Замінити (Олівець з квадратом) -->
<button class="search-cmd-btn btn-replace">
    <i class="fa-solid fa-pen-to-square"></i>Замінити
</button>

<!-- Кнопка Замінити все (Подвійна галочка) -->
<button class="search-cmd-btn btn-replace-all">
    <i class="fa-solid fa-check-double"></i>Замінити все
</button>
                </div>
            </div>
            
                        <!-- Права колонка: Заміна швидкості -->
            <div class="search-col-right">
                <div class="speed-field">
                    <div class="speed-dropdown search-speed-dropdown" data-value="100M">
                        <button type="button" class="speed-dropdown-toggle">
                            <span class="speed-dropdown-emoji">⚡</span>
                            <span class="speed-dropdown-value">100M</span>
                            <i class="fa-solid fa-chevron-down speed-dropdown-arrow"></i>
                        </button>
                        <div class="speed-dropdown-list">
                            <div class="speed-dropdown-item" data-value="10M">10M</div>
                            <div class="speed-dropdown-item" data-value="20M">20M</div>
                            <div class="speed-dropdown-item" data-value="30M">30M</div>
                            <div class="speed-dropdown-item" data-value="40M">40M</div>
                            <div class="speed-dropdown-item" data-value="50M">50M</div>
                            <div class="speed-dropdown-item" data-value="60M">60M</div>
                            <div class="speed-dropdown-item active" data-value="100M">100M</div>
                            <div class="speed-dropdown-item" data-value="200M">200M</div>
                            <div class="speed-dropdown-item" data-value="300M">300M</div>
                            <div class="speed-dropdown-item" data-value="500M">500M</div>
                            <div class="speed-dropdown-item" data-value="1G">1G</div>
                        </div>
                    </div>
                    <button class="btn-replace-speed" title="Замінити швидкість у конфігу на обрану" aria-label="Замінити швидкість">
                        <i class="fa-solid fa-arrow-right-arrow-left"></i>
                    </button>
                </div>
            </div>
        </div>
    `;

    const inputFind = searchPanel.querySelector('.input-find');
    const inputReplace = searchPanel.querySelector('.input-replace');
    const btnSwap = searchPanel.querySelector('.swap-inputs-btn'); // Отримуємо кнопку
    const btnFind = searchPanel.querySelector('.btn-find');
    const btnReplace = searchPanel.querySelector('.btn-replace');
    const btnReplaceAll = searchPanel.querySelector('.btn-replace-all');

    // Підтягуємо нові елементи швидкості
    const btnReplaceSpeed = searchPanel.querySelector('.btn-replace-speed');
    const speedSelect = searchPanel.querySelector('.search-speed-dropdown');
const speedToggleBtnSearch = speedSelect.querySelector('.speed-dropdown-toggle');
const speedValueLabelSearch = speedSelect.querySelector('.speed-dropdown-value');
const speedItemsSearch = speedSelect.querySelectorAll('.speed-dropdown-item');

speedToggleBtnSearch.addEventListener('click', (e) => {
    e.stopPropagation();
    const isOpen = speedSelect.classList.toggle('open');
    if (isOpen) {
        centerActiveDropdownItem(speedSelect);
    }
});

speedItemsSearch.forEach(item => {
    item.addEventListener('click', () => {
        speedItemsSearch.forEach(i => i.classList.remove('active'));
        item.classList.add('active');

        speedSelect.dataset.value = item.dataset.value;
        speedValueLabelSearch.textContent = item.textContent;

        // Зберігаємо вибрану швидкість тільки локально
        localStorage.setItem('searchSpeed', item.dataset.value);

        speedSelect.classList.remove('open');
    });
});

speedSelect.dataset.value = savedSearchSpeed;
speedValueLabelSearch.textContent = savedSearchSpeed;
speedItemsSearch.forEach(item => {
    item.classList.toggle('active', item.dataset.value === savedSearchSpeed);
});

document.addEventListener('click', (e) => {
    if (!speedSelect.contains(e.target)) speedSelect.classList.remove('open');
});

    // === РОЗУМНА ЗАМІНА ШВИДКОСТІ ===
    btnReplaceSpeed.onclick = () => {
        const textarea = fieldGroup.querySelector('textarea');
        const text = textarea.value;
        const targetSpeed = speedSelect.dataset.value;
        
        // Магічний Regex: шукає старі швидкості (10M, 50M, 100M, 1000M, 1G) як окремі слова
        const speedRegex = /\b(?:10|20|30|40|50|60|100|200|300|500|1000)M\b|\b1G\b/gi;

        if (!speedRegex.test(text)) {
            showNotification("У шаблоні не знайдено швидкостей (10M-1G) для заміни.", 'warning');
            return;
        }

        // Замінюємо всі знайдені швидкості (хоч 1, хоч 3 штуки) на вибрану
        const newText = text.replace(speedRegex, targetSpeed);
        
        const savedScroll = textarea.scrollTop;
        textarea.value = newText;
        
        // Оновлюємо підсвітку та зберігаємо результат
        const highlighter = fieldGroup.querySelector('.highlighter-backdrop');
        updateHighlight(textarea, highlighter);
        updateBookmarksOnTextChange(fieldGroup);
        saveTemplates();
        
        textarea.scrollTop = savedScroll;
        showNotification(`Всі швидкості змінено на ${targetSpeed}!`, 'success');
    };

    // === ЛОГІКА КНОПКИ ОБМІНУ ===
    btnSwap.onclick = () => {
        const temp = inputFind.value;
        inputFind.value = inputReplace.value;
        inputReplace.value = temp;
        
        // Зберігаємо нові значення в пам'ять
        localStorage.setItem('lastSearchTerm', inputFind.value);
        localStorage.setItem('lastReplaceTerm', inputReplace.value);
    };

    inputFind.addEventListener('input', (e) => localStorage.setItem('lastSearchTerm', e.target.value));
    inputReplace.addEventListener('input', (e) => localStorage.setItem('lastReplaceTerm', e.target.value));
    
    // Закриття панелі на клавішу Escape (тепер працює для всього блоку шаблону)
    fieldGroup.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
            const isActive = searchPanel.classList.contains('active');
            if (isActive) {
                searchPanel.classList.remove('active');
                fieldGroup.dataset.isSearchOpen = 'false';
                fieldGroup.dataset.updatedAt = Date.now();
                // Після закриття пошуку повертаємо курсор назад у текст, щоб можна було відразу друкувати
                const textarea = fieldGroup.querySelector('textarea');
                if (textarea) textarea.focus();
                
                saveTemplates(); // Зберігаємо стан
            }
        }
    });

    const performFind = () => {
        const textarea = fieldGroup.querySelector('textarea');
        const term = inputFind.value;
        if (!term) return;

        const text = textarea.value;
        let startPos = textarea.selectionEnd;
        let index = text.toLowerCase().indexOf(term.toLowerCase(), startPos);

        if (index === -1) {
            index = text.toLowerCase().indexOf(term.toLowerCase(), 0);
        }

        if (index !== -1) {
            textarea.focus();
            textarea.setSelectionRange(index, index + term.length);
            // Розумна прокрутка
            const lines = text.substring(0, index).split('\n');
            const lineHeight = 21; 
            textarea.scrollTop = (lines.length * lineHeight) - (textarea.clientHeight / 2);
        } else {
            showNotification("Не знайдено", 'error');
        }
    };

    btnFind.onclick = performFind;

    btnReplace.onclick = () => {
        const textarea = fieldGroup.querySelector('textarea');
        const term = inputFind.value;
        const replacement = inputReplace.value;

        const start = textarea.selectionStart;
        const end = textarea.selectionEnd;
        const selectedText = textarea.value.substring(start, end);

        if (selectedText.toLowerCase() === term.toLowerCase() && term !== '') {
            const text = textarea.value;
            const newText = text.substring(0, start) + replacement + text.substring(end);
            
            const savedScroll = textarea.scrollTop;
            textarea.value = newText;
            
            const highlighter = fieldGroup.querySelector('.highlighter-backdrop');
            updateHighlight(textarea, highlighter);
            updateBookmarksOnTextChange(fieldGroup);
            saveTemplates();
            
            textarea.scrollTop = savedScroll;
            textarea.focus();
            textarea.setSelectionRange(start + replacement.length, start + replacement.length);
        } else {
            performFind();
        }
    };

    btnReplaceAll.onclick = () => {
        const textarea = fieldGroup.querySelector('textarea');
        const term = inputFind.value;
        const replacement = inputReplace.value;
        
        if (!term) return;

        const text = textarea.value;
        const regex = new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
        
        if (!regex.test(text)) {
            showNotification("Не знайдено", 'error');
            return;
        }

        const newText = text.replace(regex, replacement);
        
        const savedScroll = textarea.scrollTop;
        textarea.value = newText;
        
        const highlighter = fieldGroup.querySelector('.highlighter-backdrop');
        updateHighlight(textarea, highlighter);
        updateBookmarksOnTextChange(fieldGroup);
        saveTemplates();
        
        textarea.scrollTop = savedScroll;
        showNotification("Замінено!", 'success');
    };

    // --- СТРУКТУРА HTML ---

    const textareaWrapper = document.createElement('div');
    textareaWrapper.className = 'textarea-wrapper';
    
    const gutter = document.createElement('div');
    gutter.className = 'line-marker-gutter';

    const markerContainer = document.createElement('div');
    markerContainer.className = 'line-marker-container';
    gutter.appendChild(markerContainer);

    const highlightingContainer = document.createElement('div');
    highlightingContainer.className = 'highlighting-container';

    const highlighter = document.createElement('div');
    highlighter.className = 'highlighter-backdrop';

    const textarea = document.createElement('textarea');
    textarea.placeholder = 'Введіть текст тут...';
    textarea.value = content;
    highlighter.innerHTML = escapeHtml(content) + '\n';
    
    let isScrolling = false;
    const syncScroll = () => {
        if (!isScrolling) {
            window.requestAnimationFrame(() => {
                markerContainer.style.transform = `translateY(-${textarea.scrollTop}px)`;
                highlighter.scrollTop = textarea.scrollTop;
                highlighter.scrollLeft = textarea.scrollLeft;
                isScrolling = false;
            });
            isScrolling = true;
        }
    };

    let bookmarksTimeout;
    textarea.addEventListener('input', () => {
        fieldGroup.dataset.updatedAt = Date.now();
        updateHighlight(textarea, highlighter);
        
        clearTimeout(bookmarksTimeout);
        bookmarksTimeout = setTimeout(() => {
            updateBookmarksOnTextChange(fieldGroup);
        }, 5);

        debouncedSaveTemplates();
    });
    textarea.addEventListener('scroll', syncScroll);

    const selectionHandler = () => requestAnimationFrame(() => updateHighlight(textarea, highlighter));
    textarea.addEventListener('mouseup', selectionHandler);
    textarea.addEventListener('keyup', selectionHandler);
    textarea.addEventListener('blur', () => {
    updateHighlight(textarea, highlighter);
    if (SyncManager.pending) SyncManager.flush();
});

    gutter.onclick = (event) => {
        // ... (Стара логіка gutter залишається без змін) ...
        const style = window.getComputedStyle(textarea);
        const fontSize = parseFloat(style.fontSize) || 14;
        let lineHeight = parseFloat(style.lineHeight);
        if (isNaN(lineHeight) || lineHeight < fontSize) {
            lineHeight = fontSize * 1.5;
        }
        const paddingTop = parseFloat(style.paddingTop) || 10;
        const rect = gutter.getBoundingClientRect();
        const clickY = event.clientY - rect.top; 
        const absoluteY = clickY + textarea.scrollTop;
        let rawLineIndex = Math.floor((absoluteY - paddingTop - 3) / lineHeight);
        if (rawLineIndex < 0) rawLineIndex = 0;
        const clickedLineNumber = rawLineIndex + 1;
        const lines = textarea.value.split('\n');
        if (clickedLineNumber > lines.length) return;
        let currentBookmarks = JSON.parse(fieldGroup.dataset.bookmarks || '[]');
        const existingBookmarkIndex = currentBookmarks.findIndex(b => b.lineNumber === clickedLineNumber);
        if (existingBookmarkIndex > -1) {
            currentBookmarks.splice(existingBookmarkIndex, 1);
        } else {
            currentBookmarks.push({lineNumber: clickedLineNumber, content: lines[clickedLineNumber - 1]});
        }
        fieldGroup.dataset.bookmarks = JSON.stringify(currentBookmarks);
        renderLineMarkers(fieldGroup);
        saveTemplates();
    };
    
    highlightingContainer.appendChild(highlighter);
    highlightingContainer.appendChild(textarea);
    textareaWrapper.appendChild(gutter);
    textareaWrapper.appendChild(highlightingContainer);

// Створюємо допоміжну функцію для генерації розділювача
    const createSeparator = () => {
        const sep = document.createElement('div');
        sep.className = 'action-separator';
        return sep;
    };
    
    headerDiv.appendChild(dragHandle);
    headerDiv.appendChild(nameInput);

    actionsDiv.appendChild(configToggleButton);
    actionsDiv.appendChild(createSeparator());
    
    // Група 1: Копіювання
    actionsDiv.appendChild(copyButton);
    actionsDiv.appendChild(pasteClipboardButton);
    
    actionsDiv.appendChild(createSeparator()); // --- РОЗДІЛЮВАЧ ---
    
    // Група 2: Вставка
    actionsDiv.appendChild(pasteLoginButton);
    
    actionsDiv.appendChild(createSeparator()); // --- РОЗДІЛЮВАЧ ---
    
    // Група 3: Інструменти
    actionsDiv.appendChild(searchToggleButton);
    
    actionsDiv.appendChild(createSeparator()); // --- РОЗДІЛЮВАЧ ---
    
    // Група 4: Небезпечні дії
    actionsDiv.appendChild(clearButton);
    actionsDiv.appendChild(deleteButton);
    
    headerDiv.appendChild(actionsDiv);
    
    const resizeHandle = document.createElement('div');
    resizeHandle.className = 'resize-handle';    
    
    fieldGroup.appendChild(headerDiv); 
    fieldGroup.appendChild(configPanel);
    fieldGroup.appendChild(searchPanel); 
    fieldGroup.appendChild(textareaWrapper);
    fieldGroup.appendChild(resizeHandle);

    // Встановлюємо відкритий стан ДО додавання в DOM, щоб не спрацьовувала анімація
    fieldGroup.dataset.isSearchOpen = isSearchOpen ? 'true' : 'false';
    fieldGroup.dataset.isConfigOpen = isConfigOpen ? 'true' : 'false';

    if (isSearchOpen) searchPanel.classList.add('active');
    if (isConfigOpen) configPanel.classList.add('active');

    container.appendChild(fieldGroup); 
    
    initDraggableAndResizable(fieldGroup);
    renderLineMarkers(fieldGroup);
    
    if (window.textareaObserver) window.textareaObserver.observe(textarea);
    
    // === ДОДАНО: Відслідковуємо, де стоїть курсор ===
    fieldGroup.addEventListener('focusin', (e) => {
        if (e.target.tagName === 'TEXTAREA' || (e.target.tagName === 'INPUT' && e.target.type === 'text')) {
            lastFocusedElement = e.target;
        }
    });
    
    return fieldGroup;
    
    // НАДІЙНЕ ВІДКРИТТЯ: Записуємо стан в пам'ять елемента і візуально відкриваємо
    fieldGroup.dataset.isSearchOpen = isSearchOpen ? 'true' : 'false';
    fieldGroup.dataset.isConfigOpen = isConfigOpen ? 'true' : 'false';

    if (isSearchOpen) searchPanel.classList.add('active');
    if (isConfigOpen) configPanel.classList.add('active');
}

function renderLineMarkers(fieldGroup) {
    if (!fieldGroup) return;
    const markerContainer = fieldGroup.querySelector('.line-marker-container');
    const textarea = fieldGroup.querySelector('textarea');
    if (!markerContainer || !textarea) return;

    // 1. Знаходимо або створюємо "дзеркало" (mirror)
    let mirror = fieldGroup.querySelector('.textarea-mirror');
    if (!mirror) {
        mirror = document.createElement('div');
        mirror.className = 'textarea-mirror';
        mirror.style.cssText = `
            position: absolute;
            top: 0; left: 0;
            visibility: hidden;
            height: auto;
            white-space: pre-wrap;
            overflow-wrap: break-word;
            word-wrap: break-word;
            pointer-events: none;
            z-index: -100;
            box-sizing: border-box;
            border: 1px solid transparent; 
        `;
        textarea.parentNode.insertBefore(mirror, textarea);
    }

    // 2. Копіюємо стилі (дуже важливо для розрахунку переносів рядків)
    const style = window.getComputedStyle(textarea);
    
    // Захист: якщо ширина 0 (наприклад при видаленні або помилці), беремо поточну з об'єкта
    let currentWidth = textarea.clientWidth;
    if (!currentWidth || currentWidth <= 0) {
        currentWidth = parseFloat(fieldGroup.style.width) - 20;
    }
    // Захист від критичної помилки розміру
    if (isNaN(currentWidth) || currentWidth < 100) currentWidth = 430; 
    
    mirror.style.width = currentWidth + 'px';
    
    mirror.style.fontFamily = style.fontFamily;
    mirror.style.fontSize = style.fontSize;
    mirror.style.fontWeight = style.fontWeight;
    mirror.style.letterSpacing = style.letterSpacing;
    mirror.style.lineHeight = style.lineHeight;
    mirror.style.textTransform = style.textTransform;
    
    mirror.style.paddingLeft = style.paddingLeft;
    mirror.style.paddingRight = style.paddingRight;
    // Скидаємо вертикальні паддінги для дзеркала, бо ми додаємо їх вручну до позиції
    mirror.style.paddingTop = '0px'; 
    mirror.style.paddingBottom = '0px';

    // 3. Очищуємо контейнер маркерів
    markerContainer.innerHTML = ''; 
    const bookmarks = JSON.parse(fieldGroup.dataset.bookmarks || '[]');
    const lines = textarea.value.split('\n');
    
    const paddingTop = parseFloat(style.paddingTop) || 10;
    const fontSize = parseFloat(style.fontSize) || 14;
    let singleLineHeight = parseFloat(style.lineHeight);
    if (isNaN(singleLineHeight) || singleLineHeight < 5) {
        singleLineHeight = fontSize * 1.5;
    }

    // Створюємо фрагмент для швидкого оновлення DOM
    const fragment = document.createDocumentFragment();

    bookmarks.forEach(bookmark => {
        const lineIndex = bookmark.lineNumber - 1;
        if (lineIndex < 0 || lineIndex >= lines.length) return;

        let measuredHeight = 0;

        // Вимірюємо висоту попереднього тексту
        if (lineIndex > 0) {
            const textBefore = lines.slice(0, lineIndex).join('\n');
            // Додаємо \u200B (нульовий пробіл), щоб порожні рядки мали висоту
            mirror.textContent = textBefore + '\u200B';
            measuredHeight = mirror.clientHeight;
        }

        // Твоя точна формула позиціонування
        const yPosition = measuredHeight + paddingTop + (singleLineHeight / 2) - 2; 
        
        const marker = document.createElement('div');
        marker.className = 'line-marker';
        marker.textContent = '●';
        
        marker.style.top = `${yPosition}px`;
        marker.style.transform = 'translate(-50%, -50%)'; 
        marker.style.marginTop = '0';

        fragment.appendChild(marker);
    });

    markerContainer.appendChild(fragment);
}

function addTemplate() {
    const container = document.getElementById('templates-grid-wrapper');
    
    // 1. Фіксуємо поточну висоту, щоб уникнути ривків
    container.style.height = container.offsetHeight + 'px';

    const newData = { name: '', content: '', width: '450px', height: '90px' };
    const newField = createTemplateField(newData);
    
    // Тимчасово вимикаємо анімацію появи
    newField.style.transition = 'none';
    
    // 3. Через мить (коли тетріс відпрацював) робимо магію
    requestAnimationFrame(() => {
        container.style.height = 'auto';
        newField.style.transition = ''; // Повертаємо анімацію
        
        // Фокусуємось без стрибка браузера
        const nameInput = newField.querySelector('.template-name-input');
        if (nameInput) nameInput.focus({ preventScroll: true });
        
        saveTemplates();
        checkEmptyTemplatesState();

        // --- НАДІЙНА ПРОКРУТКА ---
        const scrollContainer = newField.closest('.content-card');

        if (scrollContainer) {
            requestAnimationFrame(() => {
                newField.scrollIntoView({ behavior: 'smooth', block: 'center' });
            });
        }
    });
}
    
    function saveTemplates(syncToCloud = true) {
    if (typeof isCloudSyncing !== 'undefined' && isCloudSyncing) return;

    const templates = [];
    const templateOrder = []; 
    
    document.querySelectorAll('#templates-grid-wrapper .template-field-group').forEach(group => {
        const nameInput = group.querySelector('.template-name-input');
        const textarea = group.querySelector('textarea');

        let currentId = group.dataset.id;
        if (!currentId || currentId === 'undefined') {
            currentId = generateUUID();
            group.dataset.id = currentId;
        }

        templates.push({
            id: currentId,
            updatedAt: parseInt(group.dataset.updatedAt, 10) || Date.now(),
            name: nameInput ? nameInput.value : '',
            content: textarea ? textarea.value : '',
            width: group.style.width,
            height: group.style.height,
            bookmarks: JSON.parse(group.dataset.bookmarks || '[]'),
            isSearchOpen: group.dataset.isSearchOpen === 'true',
            isConfigOpen: group.dataset.isConfigOpen === 'true'
        });
        
        templateOrder.push(currentId);
    });
    
    localStorage.setItem('textTemplates', JSON.stringify(templates));
    localStorage.setItem('templateOrder', JSON.stringify(templateOrder)); 

    if (syncToCloud && typeof syncTemplatesToCloud === 'function') {
        syncTemplatesToCloud();
    }
}

    function loadTemplates() {
    const templatesJson = localStorage.getItem('textTemplates');
    const templatesGrid = document.getElementById('templates-grid-wrapper');
    
    if (!templatesGrid) return; // Захист: якщо немає сітки, виходимо
    templatesGrid.innerHTML = ''; 
    
    if (templatesJson) {
        try {
            const templates = JSON.parse(templatesJson);
            if (Array.isArray(templates)) {
                templates.forEach((template, index) => {
                    // Захист від битих (null) збережень
                    if (!template) return; 
                    
                    try {
                        createTemplateField(template);
                    } catch (err) {
                        console.error(`Помилка малювання шаблону №${index + 1}:`, err);
                    }
                });
            }
        } catch (e) {
            console.error("Критична помилка читання збережених шаблонів:", e);
        }
    }
    checkEmptyTemplatesState();
}
    
    function exportToFile() {
        const templatesJson = localStorage.getItem('textTemplates');
        const quickNotesJson = localStorage.getItem('quickNotesData');

        // Перевіряємо, чи є хоч якісь дані
        const hasTemplates = templatesJson && templatesJson !== '[]';
        const hasNotes = quickNotesJson && quickNotesJson !== '[]';

        if (!hasTemplates && !hasNotes) {
            alert('Немає даних (шаблонів або нотаток) для експорту!');
            return;
        }

        // Об'єднуємо дані в один об'єкт
        const exportData = {
            isUltraBackup: true, // Мітка нового формату файлу
            templates: hasTemplates ? JSON.parse(templatesJson) : [],
            quickNotes: hasNotes ? JSON.parse(quickNotesJson) : []
        };

        const blob = new Blob([JSON.stringify(exportData, null, 2)], { type: 'application/json' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        
        // --- ГЕНЕРАЦІЯ НАЗВИ ФАЙЛУ (Час і Дата) ---
        const now = new Date();
        const hours = String(now.getHours()).padStart(2, '0');
        const minutes = String(now.getMinutes()).padStart(2, '0');
        const day = String(now.getDate()).padStart(2, '0');
        const month = String(now.getMonth() + 1).padStart(2, '0'); // Місяці починаються з 0
        const year = now.getFullYear();

        // Формуємо рядок: templates-ГОДИНИ-ХВИЛИНИ_ДЕНЬ-МІСЯЦЬ-РІК
        a.download = `templates-${hours}-${minutes}-(${day}-${month}-${year}).json`;
        
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(a.href);
    }

    function handleFileImport(event) {
    const fileInput = event.target;
    if (!fileInput.files.length) return;
    const file = fileInput.files[0];

    const reader = new FileReader();
    reader.onload = (e) => {
        try {
            const parsedData = JSON.parse(e.target.result);
            let templatesToImport = [];
            let notesToImport = [];

            // Перевіряємо формат файлу (старий чи новий UltraBackup)
            if (Array.isArray(parsedData)) {
                templatesToImport = parsedData;
            } else if (parsedData && parsedData.isUltraBackup) {
                templatesToImport = parsedData.templates || [];
                notesToImport = parsedData.quickNotes || [];
            } else {
                throw new Error("Некоректний формат файлу");
            }
            
            // --- 1. ІМПОРТ ШАБЛОНІВ ---
            const templatesGrid = document.getElementById('templates-grid-wrapper');
            if (templatesGrid) templatesGrid.innerHTML = ''; 
            
            templatesToImport.forEach(template => {
                if (template) createTemplateField(template); 
            });
            
            saveTemplates();
            checkEmptyTemplatesState(); 
            
            // --- 2. ІМПОРТ НОТАТОК (ЗАХИСТ ВІД ДУБЛІКАТІВ ЗА ТЕКСТОМ ТА ID) ---
            if (parsedData.isUltraBackup && notesToImport.length > 0) {
                let existingNotes = JSON.parse(localStorage.getItem('quickNotesData') || '[]');
                
                // Нормалізуємо існуючі нотатки (якщо трапляються старі текстові рядки)
                existingNotes = existingNotes.map(n => 
                    typeof n === 'string' ? { id: generateUUID(), text: n, updatedAt: Date.now() } : n
                );

                // Збираємо текст та ID вже наявних нотаток
                const existingTexts = new Set(existingNotes.map(n => (n.text || '').trim().toLowerCase()));
                const existingIds = new Set(existingNotes.map(n => n.id));

                const newUniqueNotes = [];

                notesToImport.forEach(note => {
                    // Витягуємо текст і ID незалежно від того, старий це формат чи новий
                    const rawText = typeof note === 'string' ? note : (note.text || '');
                    const cleanText = rawText.trim();
                    const noteId = (typeof note === 'object' && note.id) ? note.id : generateUUID();

                    if (!cleanText) return; // Пропускаємо порожні

                    // Перевіряємо: якщо такого тексту і такого ID ще немає в базі
                    if (!existingTexts.has(cleanText.toLowerCase()) && !existingIds.has(noteId)) {
                        newUniqueNotes.push({
                            id: noteId,
                            text: cleanText,
                            updatedAt: (typeof note === 'object' && note.updatedAt) ? note.updatedAt : Date.now()
                        });
                        // Додаємо до перевірки, щоб не було дублів усередині самого файлу
                        existingTexts.add(cleanText.toLowerCase());
                        existingIds.add(noteId);
                    }
                });

                // Об'єднуємо тільки дійсно нові нотатки
                let combinedNotes = [...existingNotes, ...newUniqueNotes];
                
                localStorage.setItem('quickNotesData', JSON.stringify(combinedNotes));
                localStorage.setItem('quickNotesOrder', JSON.stringify(combinedNotes.map(n => n.id)));
                
                // Оновлюємо глобальний масив та інтерфейс
                quickNotesArray = combinedNotes;
                renderQuickNotes();

                // Відправляємо оновлені нотатки в хмару
                if (typeof syncNotesToCloud === 'function') {
                    syncNotesToCloud();
                }
            }
            
            // Візуальне повідомлення
            setTimeout(() => {
    showNotification(parsedData.isUltraBackup 
        ? "Дані об'єднано і синхронізовано з хмарою ☁️" 
        : "Шаблони імпортовано і відправлено у хмару ☁️");
}, 50);

        } catch (error) {
            console.error("Помилка імпорту:", error);
            alert('Помилка! Не вдалося прочитати файл. Можливо, він пошкоджений.');
        }
    };
    reader.readAsText(file);
    
    // Скидаємо інпут ТІЛЬКИ після завершення читання файлу
    reader.onloadend = () => {
        fileInput.value = ''; 
    };
}

// --- ФУНКЦІЇ ІСТОРІЇ ---
function toggleHistory() {
    const wrapper = document.getElementById('history-content-wrapper');
    const btn = document.getElementById('history-toggle-btn');
    const isOpen = wrapper.classList.toggle('open');
    btn.classList.toggle('active', isOpen);
    
    // Ми ПОВНІСТЮ видалили блок із setTimeout та scrollIntoView.
    // Тепер історія просто плавно відкриється вниз без ривків екрану!
}

function loadHistory() {
    const history = JSON.parse(localStorage.getItem('loginHistory') || '[]');
    renderHistory(history);
}

function addToHistory(login, originalName) {
    let history = JSON.parse(localStorage.getItem('loginHistory') || '[]');
    history = history.filter(item => item.login !== login);
    
    // ДОДАНО id та updatedAt
    history.unshift({ id: generateUUID(), login, originalName, updatedAt: Date.now() });
    
    if (history.length > 8) history = history.slice(0, 8);
    localStorage.setItem('loginHistory', JSON.stringify(history));
    syncHistoryToCloud();
    renderHistory(history);
}

function renderHistory(history) {
    const listContainer = document.getElementById('history-list');
    const countSpan = document.getElementById('history-count');
    const section = document.querySelector('.history-section');
    const clearBtn = document.getElementById('clear-history-btn');
    
    // Оновлюємо лічильник
    if (countSpan) countSpan.textContent = history.length;
    
    // Очищуємо список
    listContainer.innerHTML = '';

    // Блок ЗАВЖДИ показуємо
    section.style.display = 'block'; 

    // Якщо пусто - пишемо повідомлення і ховаємо кнопку "смітник"
    if (history.length === 0) {
        listContainer.innerHTML = '<div class="empty-history-msg">Історія порожня.<br><span>Логіни зберігаються у хмарі автоматично.</span></div>';
        if(clearBtn) clearBtn.style.display = 'none'; // Ховаємо смітник, бо нема що чистити
        return;
    }
    
    // Якщо не пусто - показуємо смітник
    if(clearBtn) clearBtn.style.display = 'flex';

    // Малюємо список
    history.forEach(item => {
        const div = document.createElement('div');
        div.className = 'history-item';

        // 1. Верхній рядок: Логін + кнопка копіювання
        const loginRow = document.createElement('div');
        loginRow.className = 'history-row';

        const loginSpan = document.createElement('span');
        loginSpan.className = 'history-login';
        loginSpan.textContent = item.login || '';
        loginSpan.title = item.login || '';

        const copyLoginBtn = document.createElement('button');
        copyLoginBtn.type = 'button';
        copyLoginBtn.className = 'history-copy-btn';
        copyLoginBtn.title = 'Копіювати логін';
        copyLoginBtn.innerHTML = '<i class="fas fa-copy"></i>';
        copyLoginBtn.addEventListener('click', () => copyFromHistory(item.login, copyLoginBtn, 'Логін'));

        loginRow.appendChild(loginSpan);
        loginRow.appendChild(copyLoginBtn);

        // 2. Нижній рядок: ПІБ + кнопка копіювання
        const nameRow = document.createElement('div');
        nameRow.className = 'history-row';

        const nameSmall = document.createElement('small');
        nameSmall.className = 'history-name';
        nameSmall.textContent = item.originalName || '';
        nameSmall.title = item.originalName || '';

        const copyNameBtn = document.createElement('button');
        copyNameBtn.type = 'button';
        copyNameBtn.className = 'history-copy-btn';
        copyNameBtn.title = 'Копіювати ПІБ';
        copyNameBtn.innerHTML = '<i class="fas fa-copy"></i>';
        copyNameBtn.addEventListener('click', () => copyFromHistory(item.originalName, copyNameBtn, 'ПІБ'));

        nameRow.appendChild(nameSmall);
        nameRow.appendChild(copyNameBtn);

        div.appendChild(loginRow);
        div.appendChild(nameRow);
        listContainer.appendChild(div);
    });
}

function copyFromHistory(text, button, label = 'Скопійовано') {
    if (!text) return;
    navigator.clipboard.writeText(text).then(() => {
        showCopyCheckmark(button, 1500);
        showNotification(`${label} скопійовано: ${text}`, 'success');
    }).catch(err => {
        console.error('Помилка копіювання:', err);
        showNotification('Помилка копіювання!', 'error');
    });
}

document.getElementById('clear-history-btn').addEventListener('click', () => {
    if (confirm('Очистити історію логінів? (Вона буде очищена у хмарі та на всіх ваших пристроях)')) {
        localStorage.removeItem('loginHistory');
        renderHistory([]);
        // Очищаємо історію і в хмарі:
        if (typeof syncHistoryToCloud === 'function') syncHistoryToCloud([]);
    }
});

// === ЗМІННІ ДЛЯ ГЕНЕРАТОРА КОНФІГІВ ===
let OLT_CONFIGS = { ultranet: [], energy: [] };
let OLT_TEMPLATES = {}; 
let PON_ONU_TEMPLATES = { gpon: "", epon: "" }; // <--- НОВЕ: Зберігаємо PON-ONU тут
let SIGNAL_TEMPLATES = { gpon: "", epon: "" };
let REG_TEMPLATES = { gpon: "", epon: "" };    // ДОДАНО
let SWITCH_TEMPLATES = { gpon: "", epon: "" }; // ДОДАНО

let lastOltText = null;
function loadOltConfigs() {
     return fetch('olt_configs.txt?v=' + Date.now(), { cache: 'no-store' })
        .then(res => {
            if (!res.ok) throw new Error("Файл olt_configs.txt не знайдено");
            return res.text();
        })
        .then(text => {
            if (text === lastOltText) return; // нічого не змінилось
            lastOltText = text;

            OLT_CONFIGS = { ultranet: [], energy: [] };
            OLT_TEMPLATES = {};
            PON_ONU_TEMPLATES = { gpon: "", epon: "" }; 
            SIGNAL_TEMPLATES = { gpon: "", epon: "" };
            REG_TEMPLATES = { gpon: "", epon: "" };    
            SWITCH_TEMPLATES = { gpon: "", epon: "" }; 
            
            let currentSection = null; 
            let currentTemplateName = null;

            // Вирізаємо системні символи Windows, розбиваємо на рядки
            const lines = text.replace(/\r/g, '').split('\n');
            
            lines.forEach(line => {
                const trimmed = line.trim();
                
                // Ігноруємо коментарі
                if (trimmed.startsWith('#')) return; 

                // 1. Шукаємо заголовки
                const templateMatch = trimmed.match(/^\[TEMPLATE:\s*(.+)\]$/i);
                if (templateMatch) {
                    currentSection = 'template';
                    currentTemplateName = templateMatch[1].trim();
                    OLT_TEMPLATES[currentTemplateName] = ''; 
                    return;
                }

                if (trimmed.toUpperCase() === '[GPON PON-ONU]') { currentSection = 'gpon_pon_onu'; return; }
                if (trimmed.toUpperCase() === '[EPON PON-ONU]') { currentSection = 'epon_pon_onu'; return; }
                if (trimmed.toUpperCase() === '[WRITE-SHOW-PON-POWER GPON]') { currentSection = 'gpon_signal'; return; }
                if (trimmed.toUpperCase() === '[WRITE-SHOW-PON-POWER EPON]') { currentSection = 'epon_signal'; return; }
                if (trimmed.toUpperCase() === '[GPON ONU REG]') { currentSection = 'gpon_reg'; return; }
                if (trimmed.toUpperCase() === '[EPON ONU REG]') { currentSection = 'epon_reg'; return; }
                if (trimmed.toUpperCase() === '[GPON ONU SWITCH]') { currentSection = 'gpon_switch'; return; }
                if (trimmed.toUpperCase() === '[EPON ONU SWITCH]') { currentSection = 'epon_switch'; return; }
                if (trimmed === '[Ultranet]') { currentSection = 'ultranet'; return; } 
                else if (trimmed === '[ISP Energy]') { currentSection = 'energy'; return; }

                // Якщо рядок порожній, пропускаємо його лише для списків ОЛТ. 
                // Для команд (шаблонів) ми порожні рядки ЗБЕРІГАЄМО!
                if (!trimmed) {
                    if (['ultranet', 'energy', null].includes(currentSection)) return;
                }

                // Записуємо рядки (БЕРЕМО line, А НЕ trimmed, ЩОБ ЗБЕРЕГТИ ПРОБІЛИ!)
                if (currentSection === 'template' && currentTemplateName) {
                    OLT_TEMPLATES[currentTemplateName] += line + '\n';
                } else if (currentSection === 'gpon_pon_onu') {
                    PON_ONU_TEMPLATES.gpon += line + '\n';
                } else if (currentSection === 'epon_pon_onu') {
                    PON_ONU_TEMPLATES.epon += line + '\n';
                } else if (currentSection === 'gpon_signal') {
                    SIGNAL_TEMPLATES.gpon += line + '\n';
                } else if (currentSection === 'epon_signal') {
                    SIGNAL_TEMPLATES.epon += line + '\n';
                } else if (currentSection === 'gpon_reg') {
                    REG_TEMPLATES.gpon += line + '\n';
                } else if (currentSection === 'epon_reg') {
                    REG_TEMPLATES.epon += line + '\n';
                } else if (currentSection === 'gpon_switch') {
                    SWITCH_TEMPLATES.gpon += line + '\n';
                } else if (currentSection === 'epon_switch') {
                    SWITCH_TEMPLATES.epon += line + '\n';
                } else if (currentSection === 'ultranet' || currentSection === 'energy') {
                    
                    const splitIndex = trimmed.indexOf('=');
                    if (splitIndex !== -1) {
                        const oltName = trimmed.substring(0, splitIndex).trim();
                        const rest = trimmed.substring(splitIndex + 1).trim();
                        
                        let tplName = rest;
                        let defVlan = "";
                        
                        const vlanMatch = rest.match(/(.*?)\s+(\d+)$/);
                        if (vlanMatch) {
                            tplName = vlanMatch[1].trim(); 
                            defVlan = vlanMatch[2].trim(); 
                        }
                        
                        OLT_CONFIGS[currentSection].push({ 
                            name: oltName, 
                            templateName: tplName, 
                            defaultVlan: defVlan 
                        });
                    }
                }
            });

            // Видаляємо технічний перенос '\n', який додавався до останнього рядка кожної секції.
            // Але якщо ви спеціально залишили пустий рядок у файлі - він залишиться!
            const trimLastNewline = (str) => str.replace(/\n$/, '');
            
            for (let key in OLT_TEMPLATES) OLT_TEMPLATES[key] = trimLastNewline(OLT_TEMPLATES[key]);
            PON_ONU_TEMPLATES.gpon = trimLastNewline(PON_ONU_TEMPLATES.gpon);
            PON_ONU_TEMPLATES.epon = trimLastNewline(PON_ONU_TEMPLATES.epon);
            SIGNAL_TEMPLATES.gpon = trimLastNewline(SIGNAL_TEMPLATES.gpon);
            SIGNAL_TEMPLATES.epon = trimLastNewline(SIGNAL_TEMPLATES.epon);
            REG_TEMPLATES.gpon = trimLastNewline(REG_TEMPLATES.gpon);
            REG_TEMPLATES.epon = trimLastNewline(REG_TEMPLATES.epon);
            SWITCH_TEMPLATES.gpon = trimLastNewline(SWITCH_TEMPLATES.gpon);
            SWITCH_TEMPLATES.epon = trimLastNewline(SWITCH_TEMPLATES.epon);
        })
        .catch(err => console.log("Помилка завантаження конфігів OLT:", err));
}

// === ЛОГІКА ПРИХОВУВАННЯ ТА ВІДНОВЛЕННЯ ВКЛАДОК (НАДІЙНА ВЕРСІЯ) ===
function initTabManagement() {
    const tabsContainer = document.querySelector('.tabs');
    const tabs = document.querySelectorAll('.tab-button');
    const addTabBtn = document.getElementById('add-tab-btn');
    const addTabMenu = document.getElementById('add-tab-menu');
    const wrapper = document.querySelector('.add-tab-wrapper');

    // 1. Завантажуємо стан (які вкладки закриті)
    let closedTabs = JSON.parse(localStorage.getItem('closedTabsData') || '[]');

    closedTabs.forEach(tabId => {
        const tab = document.querySelector(`.tab-button[data-tab="${tabId}"]`);
        if (tab) tab.classList.add('is-closed');
    });

    // 2. Генерація меню ПЛЮС
    function updateAddMenu() {
        addTabMenu.innerHTML = '';
        const hiddenTabs = Array.from(document.querySelectorAll('.tab-button.is-closed'));

        if (hiddenTabs.length === 0) {
            addTabBtn.style.display = 'none';
            wrapper.classList.remove('open');
            addTabBtn.classList.remove('menu-open');
            return;
        }

        addTabBtn.style.display = 'flex';

        hiddenTabs.forEach(tab => {
            const iconHTML = tab.querySelector('i:not(.fa-xmark)').outerHTML;
            // Витягуємо текст вкладки, ігноруючи текст хрестика
            let title = '';
            tab.childNodes.forEach(node => {
                if (node.nodeType === 3) title += node.textContent; // Текстові вузли
            });
            title = title.trim();

            const tabId = tab.dataset.tab;

            const item = document.createElement('div');
            item.className = 'add-tab-item';
            item.innerHTML = `${iconHTML} <span>${title}</span>`;
            
            item.onclick = (e) => {
                e.stopPropagation();
                tab.classList.remove('is-closed');
                
                closedTabs = closedTabs.filter(id => id !== tabId);
                localStorage.setItem('closedTabsData', JSON.stringify(closedTabs));
                
                updateAddMenu();
                switchTab(tabId);
                
                wrapper.classList.remove('open');
                addTabBtn.classList.remove('menu-open');
            };
            
            addTabMenu.appendChild(item);
        });
    }

    // 3. БРОНЕБІЙНИЙ КЛІК ПО ХРЕСТИКУ (Делегування подій)
    tabsContainer.addEventListener('click', (e) => {
        // Перевіряємо, чи клікнули саме по хрестику (або по іконці всередині нього)
        const closeBtn = e.target.closest('.close-tab-btn');
        if (!closeBtn) return; // Якщо ні - ігноруємо

        e.stopPropagation(); // Зупиняємо подію
        
        const tab = closeBtn.closest('.tab-button');
        if (!tab) return;
        
        // === НОВЕ: ПЕРЕВІРКА НА ОСТАННЮ ВКЛАДКУ ===
        // Рахуємо всі вкладки, які зараз НЕ закриті
        const allTabs = document.querySelectorAll('.tab-button');
        const openTabs = Array.from(allTabs).filter(t => !t.classList.contains('is-closed'));
        
        // Якщо відкрита лише 1 вкладка і це саме та, яку ми намагаємось закрити
        if (openTabs.length === 1 && openTabs[0] === tab) {
            showNotification("Не можна закрити останню вкладку!", 'warning');
            return; // Зупиняємо функцію, вкладка не закриється
        }
        // ==========================================

        const tabId = tab.dataset.tab;
        
        // Якщо закриваємо активну вкладку
        if (tab.classList.contains('active')) {
            const nextAvailableTab = Array.from(tabs).find(t => 
                t !== tab && !t.classList.contains('is-closed')
            );
            
            if (nextAvailableTab) {
                switchTab(nextAvailableTab.dataset.tab);
            } else {
                document.querySelectorAll('.container[data-content]').forEach(c => c.classList.remove('active'));
                localStorage.removeItem('activeTab');
            }
        }

        // Візуально ховаємо вкладку
        tab.classList.add('is-closed');
        
        // Зберігаємо в пам'ять
        if (!closedTabs.includes(tabId)) {
            closedTabs.push(tabId);
            localStorage.setItem('closedTabsData', JSON.stringify(closedTabs));
        }
        
        updateAddMenu();
    });

    // 4. Відкриття/Закриття меню ПЛЮС
    addTabBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        wrapper.classList.toggle('open');
        addTabBtn.classList.toggle('menu-open');
    });

    document.addEventListener('click', (e) => {
        if (wrapper && !wrapper.contains(e.target)) {
            wrapper.classList.remove('open');
            addTabBtn.classList.remove('menu-open');
        }
    });

    updateAddMenu();
}

    document.addEventListener('DOMContentLoaded', () => {
	// 1. Відновлення порядку при завантаженні
    function loadTabOrder() {
        const tabsContainer = document.querySelector('.tabs');
        if (!tabsContainer) return;
        
        let savedOrder = null;
        try {
            savedOrder = JSON.parse(localStorage.getItem('tabOrder'));
        } catch (e) {}

        if (!savedOrder || !Array.isArray(savedOrder)) return;

        const currentTabs = Array.from(tabsContainer.children);
        const tabsMap = {}; 
        
        // Створюємо мапу існуючих вкладок
        currentTabs.forEach(tab => {
            if (tab.dataset.tab) tabsMap[tab.dataset.tab] = tab;
        });

        // Вставляємо вкладки у збереженому порядку
        savedOrder.forEach(tabId => {
            if (tabsMap[tabId]) {
                tabsContainer.appendChild(tabsMap[tabId]);
                delete tabsMap[tabId]; // Видаляємо з мапи, щоб не дублювати
            }
        });

        // Якщо є нові вкладки (яких немає в пам'яті), додаємо їх в кінець
        Object.values(tabsMap).forEach(tab => tabsContainer.appendChild(tab));
    }

    // 2. Збереження порядку
    function saveTabOrder() {
        const tabs = document.querySelectorAll('.tab-button');
        const order = Array.from(tabs).map(tab => tab.dataset.tab);
        localStorage.setItem('tabOrder', JSON.stringify(order));
    }
    
    // 3. Ініціалізація перетягування
    function initTabDragging() {
        const tabs = document.querySelectorAll('.tab-button');
        const tabsContainer = document.querySelector('.tabs');
        let draggedTab = null;

        tabs.forEach(tab => {
            tab.setAttribute('draggable', 'true');

            // ПОЧАТОК: Коли почали тягнути
            tab.addEventListener('dragstart', (e) => {
                draggedTab = tab;
                e.dataTransfer.effectAllowed = 'move';
                setTimeout(() => tab.classList.add('dragging'), 0);
            });

            // КІНЕЦЬ: Коли відпустили
            tab.addEventListener('dragend', () => {
                draggedTab = null;
                tab.classList.remove('dragging');
                saveTabOrder(); // Зберігаємо новий порядок
            });

            // Забороняємо події на дочірніх елементах (іконках)
            tab.addEventListener('dragover', (e) => e.preventDefault());
        });

        // === НОВЕ: Забороняємо браузеру показувати "перекреслений круг" при вході в зону
        tabsContainer.addEventListener('dragenter', (e) => {
            e.preventDefault();
            e.dataTransfer.dropEffect = 'move';
        });

        // ЛОГІКА СОРТУВАННЯ (коли тягнемо НАД контейнером)
        tabsContainer.addEventListener('dragover', (e) => {
            e.preventDefault(); // Дозволяємо дроп
            e.dataTransfer.dropEffect = 'move'; // ПРИМУСОВО вмикаємо курсор "переміщення"
            
            const draggingItem = document.querySelector('.dragging');
            if (!draggingItem) return;

            // Знаходимо вкладку, над якою зараз знаходиться мишка
            const targetTab = e.target.closest('.tab-button:not(.dragging)');
            if (!targetTab) return;

            const rect = targetTab.getBoundingClientRect();
            
            // Визначаємо напрямок руху за допомогою позиції елементів у DOM
            const isMovingRight = draggingItem.compareDocumentPosition(targetTab) & Node.DOCUMENT_POSITION_FOLLOWING;

            if (isMovingRight) {
                // Тягнемо ЗЛІВА НАПРАВО. 
                if (e.clientX > rect.left + (rect.width * 0.2)) {
                    tabsContainer.insertBefore(draggingItem, targetTab.nextSibling);
                }
            } else {
                // Тягнемо СПРАВА НАЛІВО. 
                if (e.clientX < rect.left + (rect.width * 0.8)) {
                    tabsContainer.insertBefore(draggingItem, targetTab);
                }
            }
        });
    }

    // ЗАПУСК
    try { loadTemplates(); } catch(e) { console.error("Помилка при loadTemplates:", e); }

    restoreActiveDeviceType();
    loadTabOrder();
    initTabDragging();
    initTabManagement();
    loadCommandsFromFile();
    setupTabs();
    loadHistory();
    loadCalcAutoClearState();
    renderCalcHistory();
    loadOltConfigs();

// === БЕЗПЕЧНА ЛОГІКА КНОПОК ДАТИ ===
// Універсальна функція для додавання періоду до кінцевої дати
const addDurationToEndDate = (monthsToAdd, yearsToAdd) => {
    const startDateInput = document.getElementById('start-date');
    const endDateInput = document.getElementById('end-date');

    if (!startDateInput || !endDateInput) return; // Захист

    const startDateValue = startDateInput.value;
    if (!startDateValue) {
        showNotification("Спочатку встановіть початкову дату!", 'warning');
        return;
    }

    // Розбиваємо дату на складові (рік, місяць, день)
    const [yearStr, monthStr, dayStr] = startDateValue.split('-');
    let year = parseInt(yearStr, 10);
    let month = parseInt(monthStr, 10) - 1; // У JS місяці починаються з 0
    let day = parseInt(dayStr, 10);

    // Рахуємо цільовий місяць і рік
    let targetMonth = month + monthsToAdd;
    let targetYear = year + yearsToAdd;

    // Створюємо тимчасову дату на 1-ше число цільового місяця, 
    // щоб JS сам розрахував перехід на наступний рік (якщо місяць > 11)
    let tempDate = new Date(targetYear, targetMonth, 1);
    let finalYear = tempDate.getFullYear();
    let finalMonth = tempDate.getMonth();

    // Дізнаємося, скільки максимум днів у цьому цільовому місяці
    // (0-й день наступного місяця повертає останній день поточного)
    let maxDaysInTargetMonth = new Date(finalYear, finalMonth + 1, 0).getDate();

    // РОЗУМНЕ ОБМЕЖЕННЯ:
    // Якщо початковий день був 31, а в новому місяці лише 28 днів, 
    // Math.min вибере 28.
    let finalDay = Math.min(day, maxDaysInTargetMonth);

    // Створюємо фінальну дату
    const newEndDate = new Date(finalYear, finalMonth, finalDay);

    endDateInput.value = formatDate(newEndDate);
    if (typeof handleInputAndTimer === 'function') handleInputAndTimer(); 
};

// Безпечна прив'язка до кнопок
const btn6m = document.getElementById('add-6-months-btn');
if (btn6m) btn6m.addEventListener('click', () => addDurationToEndDate(6, 0));

const btn7m = document.getElementById('add-7-months-btn');
if (btn7m) btn7m.addEventListener('click', () => addDurationToEndDate(7, 0));

const btn1y = document.getElementById('add-1-year-btn');
if (btn1y) btn1y.addEventListener('click', () => addDurationToEndDate(0, 1));

const btnStartDateNow = document.getElementById('set-start-now-btn');
if (btnStartDateNow) btnStartDateNow.addEventListener('click', () => {
    const startInput = document.getElementById('start-date');
    if (startInput) startInput.value = formatDate(new Date());
    handleInputAndTimer();
});

const btnStartTimeNow = document.getElementById('set-start-time-now-btn');
if (btnStartTimeNow) btnStartTimeNow.addEventListener('click', () => {
    const startTimeInput = document.getElementById('start-time');
    if (startTimeInput) startTimeInput.value = formatTime(new Date());
    handleInputAndTimer();
});

const btnEndDateNow = document.getElementById('set-end-now-btn');
if (btnEndDateNow) btnEndDateNow.addEventListener('click', () => {
    const startInput = document.getElementById('start-date');
    const endInput = document.getElementById('end-date');
    let baseDate;

    if (startInput && startInput.value) {
        const [y, m, d] = startInput.value.split('-').map(Number);
        baseDate = new Date(y, m - 1, d);
    } else {
        baseDate = new Date();
    }

    baseDate.setDate(baseDate.getDate() + 1);
    if (endInput) endInput.value = formatDate(baseDate);
    handleInputAndTimer();
});

const btnEndTimeNow = document.getElementById('set-end-time-now-btn');
if (btnEndTimeNow) btnEndTimeNow.addEventListener('click', () => {
    const endTimeInput = document.getElementById('end-time');
    if (endTimeInput) endTimeInput.value = formatTime(new Date());
    handleInputAndTimer();
});

// === КНОПКИ +/- 1 МІСЯЦЬ (НАКОПИЧУВАЛЬНІ З УРАХУВАННЯМ "ЗАВТРА") ===

// Універсальна функція для додавання/віднімання місяців
const adjustMonthToEndDate = (amount) => {
    const startDateInput = document.getElementById('start-date');
    const endDateInput = document.getElementById('end-date');
    if (!endDateInput) return; // Захист

    // За замовчуванням беремо кінцеву дату
    let baseDateValue = endDateInput.value;

    // РОЗУМНА ПЕРЕВІРКА НА "ЗАВТРА"
    if (startDateInput && startDateInput.value && endDateInput.value) {
        const sDate = new Date(startDateInput.value);
        const eDate = new Date(endDateInput.value);
        
        // Створюємо "завтра" відносно початкової дати
        const sDatePlusOne = new Date(sDate);
        sDatePlusOne.setDate(sDate.getDate() + 1);

        // Якщо кінцева дата зараз стоїть на "завтра"
        if (eDate.getTime() === sDatePlusOne.getTime()) {
            baseDateValue = startDateInput.value; // Рахуємо від початкової
        }
    }

    // Якщо дата пуста, беремо поточну
    if (!baseDateValue) {
        baseDateValue = (startDateInput && startDateInput.value) ? startDateInput.value : formatDate(new Date());
    }

    // Розбиваємо дату
    const [yearStr, monthStr, dayStr] = baseDateValue.split('-');
    let year = parseInt(yearStr, 10);
    let month = parseInt(monthStr, 10) - 1;
    let day = parseInt(dayStr, 10);

    // Додаємо або віднімаємо місяць (amount може бути 1 або -1)
    let targetMonth = month + amount;

    // JS сам коректно розрахує переходи між роками
    let tempDate = new Date(year, targetMonth, 1);
    let finalYear = tempDate.getFullYear();
    let finalMonth = tempDate.getMonth();

    // Захист від 31-го числа (якщо в новому місяці менше днів)
    let maxDaysInTargetMonth = new Date(finalYear, finalMonth + 1, 0).getDate();
    let finalDay = Math.min(day, maxDaysInTargetMonth);

    // Створюємо фінальну дату і записуємо в поле
    const newEndDate = new Date(finalYear, finalMonth, finalDay);
    endDateInput.value = formatDate(newEndDate);

    // Оновлюємо таймер
    if (typeof handleInputAndTimer === 'function') handleInputAndTimer(); 
};

// Прив'язуємо функції до кнопок
const btnAddMonth = document.getElementById('add-month-btn');
if (btnAddMonth) {
    btnAddMonth.addEventListener('click', (event) => {
        event.preventDefault(); 
        adjustMonthToEndDate(1); // Передаємо +1
    });
}

const btnSubMonth = document.getElementById('sub-month-btn');
if (btnSubMonth) {
    btnSubMonth.addEventListener('click', (event) => {
        event.preventDefault(); 
        adjustMonthToEndDate(-1); // Передаємо -1
    });
}

const btnManualReset = document.getElementById('manual-reset-btn');
if (btnManualReset) {
    btnManualReset.addEventListener('click', () => {
        const autoResetBtn = document.getElementById('auto-reset-button');
        if (autoResetBtn) {
            const progressRing = autoResetBtn.querySelector('.progress-ring-fg');
            if (progressRing) {
                progressRing.removeEventListener('transitionend', resetDatesOnTimerEnd);
            }
            autoResetBtn.classList.remove('timer-running');
        }

        setDatesToTodayAndTomorrowAtMidnight();
        calculateDifference();

        const icon = btnManualReset.querySelector('i');
        if (icon && icon.animate) {
            icon.animate(
                [{ transform: 'rotate(0deg)' }, { transform: 'rotate(-360deg)' }],
                { duration: 400, easing: 'cubic-bezier(0.34, 1.2, 0.64, 1)' }
            );
        }
    });
}

// === АКТИВАЦІЯ ГЕНЕРАТОРА ЛОГІНІВ ТА ШАБЛОНІВ ===
const fullNameInput = document.getElementById('fullNameInput');
if (fullNameInput) {
    fullNameInput.addEventListener('input', generateLogins); 
}

const addTplBtn = document.getElementById('add-template-button');
if (addTplBtn) {
    addTplBtn.onclick = addTemplate;
}


    // Додаємо відсутню функцію для перемальовування маркерів
    function refreshAllMarkers() {
        document.querySelectorAll('.template-field-group').forEach(fieldGroup => {
            renderLineMarkers(fieldGroup);
        });
    }

    // 1. Чекаємо, поки завантажаться шрифти (Fira Code)
    document.fonts.ready.then(() => {
        refreshAllMarkers();
        // На всяк випадок ще раз через мить, для повільних браузерів
        setTimeout(refreshAllMarkers, 100);
        setTimeout(refreshAllMarkers, 500);
    });
    
    // 2. Додатковий наглядач за зміною розмірів елементів (ResizeObserver)
    // Це вирішить проблему назавжди: якщо з'явиться скрол, маркери перемалюються самі
    window.textareaObserver = new ResizeObserver((entries) => {
        for (let entry of entries) {
            // entry.target - це textarea
            const fieldGroup = entry.target.closest('.template-field-group');
            if (fieldGroup) {
                renderLineMarkers(fieldGroup);
            }
        }
    });

    // Підключаємо наглядач до всіх існуючих textarea
    setTimeout(() => {
        document.querySelectorAll('.template-field-group textarea').forEach(textarea => {
            window.textareaObserver.observe(textarea);
        });
    }, 200);

// Цей код один раз при завантаженні встановлює розміри для ВСІХ вкладок
document.querySelectorAll('.container[data-content]').forEach(container => {
    const defaultWidth = container.getAttribute('data-default-width') || '100%';
    const defaultHeight = container.getAttribute('data-default-height') || '600px';
    container.style.setProperty('--local-width', defaultWidth);
    container.style.setProperty('--local-height', defaultHeight);
});	
    
    const importFileInput = document.getElementById('import-file-input');
const importButton = document.getElementById('import-templates-button');
const exportButton = document.getElementById('export-templates-button');
const clearAllButton = document.getElementById('clear-all-templates-button');

// Перевіряємо, чи існують кнопки на сторінці перед тим, як вішати на них події
if (exportButton) exportButton.onclick = exportToFile;
if (importButton && importFileInput) importButton.onclick = () => importFileInput.click();
if (importFileInput) importFileInput.addEventListener('change', handleFileImport);
if (clearAllButton) clearAllButton.onclick = clearAllTemplates;

const initialTab = localStorage.getItem('activeTab') || 'login-generator';
if (initialTab === 'login-generator') generateLogins(); 
if (initialTab === 'gpon-commands') {
     const commandOutput = document.getElementById('command-output');
     if (commandOutput && commandOutput.children.length === 0) {
         displayCommands(getActiveDeviceType());
     }
}
	
// === СВЯТКОВИЙ РЕЖИМ (керується з Firebase: config/site → holidayMode) ===
(function () {
    const CACHE_KEY = 'holiday-mode-cache';
    const LOCAL_KEY = 'holiday-mode-local';
    const CHARACTERS = ['❄', '❅', '❆'];
    const container = document.getElementById('snow-container');

    if (!container) {
        console.error("Помилка: Не знайдено <div id='snow-container'>");
        return;
    }

    const rand = (min, max) => Math.random() * (max - min) + min;

    function getFlakeCount() {
        if (window.innerWidth < 800) return 16;
        if (window.innerHeight <= 800) return 22;
        return 32;
    }

    function createSnowflakes() {
        const fragment = document.createDocumentFragment();
        const count = getFlakeCount();

        for (let i = 0; i < count; i++) {
            const flake = document.createElement('div');
            flake.className = 'snowflake';
            flake.textContent = CHARACTERS[Math.floor(Math.random() * CHARACTERS.length)];
            flake.style.fontSize = Math.floor(rand(10, 25)) + 'px';
            flake.style.left = Math.floor(rand(0, 100)) + '%';
            flake.style.opacity = rand(0.3, 0.8).toFixed(2);
            // fall, sway: дві тривалості та дві затримки
            flake.style.animationDuration = `${rand(10, 20).toFixed(2)}s, ${rand(3, 7).toFixed(2)}s`;
            flake.style.animationDelay = `${(-rand(0, 20)).toFixed(2)}s, ${(-rand(0, 5)).toFixed(2)}s`;
            fragment.appendChild(flake);
        }
        container.replaceChildren(fragment);
    }

    let serverHolidayMode = false;
    let localHolidayMode = false;

    try {
        serverHolidayMode = localStorage.getItem(CACHE_KEY) === 'on';
        localHolidayMode = localStorage.getItem(LOCAL_KEY) === 'on';
    } catch (e) {}

    function applyHolidayMode(enabled) {
        document.body.classList.toggle('holiday-mode', enabled);

        if (enabled && container.childElementCount === 0) createSnowflakes();
        if (!enabled) container.replaceChildren();
    }

    // 1. Миттєво застосовуємо останній відомий стан, щоб не було мигання при завантаженні
    applyHolidayMode(serverHolidayMode || localHolidayMode);

    // 2. Слухаємо актуальне значення з Firebase (оновлюється й без перезавантаження)
    db.collection('config').doc('site').onSnapshot(
        (snap) => {
            serverHolidayMode = snap.exists && snap.data().holidayMode === true;
            try { localStorage.setItem(CACHE_KEY, serverHolidayMode ? 'on' : 'off'); } catch (e) {}
            applyHolidayMode(serverHolidayMode || localHolidayMode);
        },
        (err) => console.warn('Не вдалося прочитати налаштування свята:', err)
    );

    // 3. Ctrl + Shift + H — локальний перемикач (працює лише коли глобальний режим вимкнено)
    document.addEventListener('keydown', (e) => {
        if (e.repeat) return;
        if ((e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey && e.code === 'KeyH') {
            e.preventDefault();

            // Якщо режим увімкнено глобально у Firebase — нічого не перемикаємо і не вимикаємо
            if (serverHolidayMode) return;

            localHolidayMode = !localHolidayMode;
            try { localStorage.setItem(LOCAL_KEY, localHolidayMode ? 'on' : 'off'); } catch (err) {}
            applyHolidayMode(localHolidayMode);

            if (typeof showNotification === 'function') {
                showNotification(
                    localHolidayMode
                        ? 'Святковий режим увімкнено (тільки для вас)'
                        : 'Святковий режим вимкнено',
                    localHolidayMode ? 'success' : 'info'
                );
            }
        }
    });
})();

(function () {
    const IDLE_MS = 60000;
    const snowContainer = document.getElementById('snow-container');
    const savedSnowTimes = new WeakMap();
    let idleTimer;
    let isPaused = false;

    const pauseSnow = () => {
        if (!snowContainer || typeof snowContainer.getAnimations !== 'function') return;
        snowContainer.getAnimations({ subtree: true }).forEach((anim) => {
            const ct = anim.currentTime;
            if (typeof ct === 'number' && isFinite(ct) && !savedSnowTimes.has(anim)) {
                savedSnowTimes.set(anim, ct);
            }
            anim.pause();
        });
    };

    const resumeSnow = () => {
        if (!snowContainer || typeof snowContainer.getAnimations !== 'function') return;
        snowContainer.getAnimations({ subtree: true }).forEach((anim) => {
            if (savedSnowTimes.has(anim)) {
                const ct = savedSnowTimes.get(anim);
                savedSnowTimes.delete(anim);
                anim.currentTime = ct;
            }
            anim.play();
        });
    };

    const setPaused = (p) => {
        if (isPaused === p) return;
        isPaused = p;

        if (p) {
            clearTimeout(idleTimer);
            pauseSnow();
            document.body.classList.add('holiday-paused');
        } else {
            document.body.classList.remove('holiday-paused');
            resumeSnow();
        }
    };

    const wake = () => {
        if (document.hidden) return;
        setPaused(false);
        clearTimeout(idleTimer);
        idleTimer = setTimeout(() => setPaused(true), IDLE_MS);
    };

    window.addEventListener('blur', () => setPaused(true));
    window.addEventListener('focus', wake);
    document.addEventListener('visibilitychange', () => document.hidden ? setPaused(true) : wake());
    ['mousemove', 'keydown', 'pointerdown', 'wheel'].forEach(e =>
        window.addEventListener(e, wake, { passive: true }));

    if (document.hidden) {
        setPaused(true);
    } else {
        wake();
    }
})();

// === Святкові прикраси: ялинка + шапка зі звуком ===
(function () {
    // Налаштування для кожного елемента:
    // src       — файл у папці sounds/
    // volume    — гучність від 0.0 до 1.0
    // shakeMs   — загальна тривалість тряски в мс (1500 = 1.5 сек)
    // amplitude — сила розмаху в градусах
    // baseAngle — початковий кут нахилу елемента з CSS (ялинка: 0, шапка: 15)
    const EFFECTS = {
        tree: { src: 'sounds/jingle.mp3', volume: 0.4, shakeMs: 1200, amplitude: 6, baseAngle: 0 },
        hat:  { src: 'sounds/jingle1.mp3',  volume: 0.5, shakeMs: 1000, amplitude: 6, baseAngle: 15 }
    };
    const COOLDOWN_MS = 800; // Затримка між повторними спрацюваннями
    const SHAKE_SPEED = 0.018; // Швидкість хитання (більше = частіше трясеться)

    const audioCache = {};
    const lastPlayed = {};
    const shakeState = new WeakMap();

    function getAudio(name) {
        const cfg = EFFECTS[name];
        if (!cfg || !cfg.src) return null;

        if (!audioCache[name]) {
            const audio = new Audio(cfg.src);
            audio.preload = 'auto';
            audioCache[name] = audio;
        }
        audioCache[name].volume = Math.max(0, Math.min(1, cfg.volume ?? 0.5));
        return audioCache[name];
    }

    function triggerShake(el, cfg) {
        if (!el || !cfg || !cfg.shakeMs) return;

        const prev = shakeState.get(el);
        if (prev?.rafId) cancelAnimationFrame(prev.rafId);

        const state = {
            rafId: null,
            offset: prev ? prev.offset : 0 // Беремо поточний кут, щоб навіть повторне наведення було без ривка
        };
        shakeState.set(el, state);

        const startOffset = state.offset;
        const startTime = performance.now();
        const duration = cfg.shakeMs;
        const maxAmp = cfg.amplitude ?? 6;
        const base = cfg.baseAngle ?? 0;

        function step(now) {
            const elapsed = now - startTime;
            const progress = Math.min(1, elapsed / duration);

            // Плавний старт (перші 100 мс) і плавне згасання до повного нуля в кінці
            const fadeIn = Math.min(1, elapsed / 100);
            const fadeOut = Math.pow(1 - progress, 1.5);

            const wave = Math.sin(elapsed * SHAKE_SPEED) * maxAmp * fadeOut;
            state.offset = startOffset * (1 - fadeIn) + wave * fadeIn;

            el.style.transform = `rotate(${(base + state.offset).toFixed(2)}deg)`;

            if (progress < 1) {
                state.rafId = requestAnimationFrame(step);
            } else {
                state.offset = 0;
                state.rafId = null;
                el.style.transform = ''; // Повертаємо чистий CSS-стан
            }
        }

        state.rafId = requestAnimationFrame(step);
    }

    function play(name, el) {
        const now = Date.now();
        if (now - (lastPlayed[name] || 0) < COOLDOWN_MS) return;

        lastPlayed[name] = now;
        triggerShake(el, EFFECTS[name]);

        const audio = getAudio(name);
        if (!audio) return;

        audio.currentTime = 0;
        audio.play().catch(() => {});
    }

    function ensureDecorations() {
        const tabs = document.querySelector('.tabs');
        if (!tabs) return;
        [['holiday-tree', 'tree'], ['holiday-hat', 'hat']].forEach(([cls, name]) => {
            if (tabs.querySelector('.' + cls)) return;
            const el = document.createElement('div');
            el.className = 'holiday-deco ' + cls;
            el.setAttribute('aria-hidden', 'true');

            const hitbox = document.createElement('span');
            hitbox.className = 'holiday-hitbox';
            hitbox.addEventListener('mouseenter', () => play(name, el));

            el.appendChild(hitbox);
            tabs.appendChild(el);
        });
    }

    function init() {
        ensureDecorations();
        const tabs = document.querySelector('.tabs');
        if (tabs) new MutationObserver(ensureDecorations).observe(tabs, { childList: true });
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();

// === ЛОГІКА КНОПОК ПРОКРУТКИ ===
    const scrollUpBtn = document.getElementById('scroll-up-btn');
    const scrollDownBtn = document.getElementById('scroll-down-btn');
    
    // ОСЬ ТУТ ВИПРАВЛЕНО: Тепер ми слухаємо елемент, який реально скролиться
    const templateScrollContainer = document.getElementById('templates-grid-wrapper');

    if (scrollUpBtn && scrollDownBtn && templateScrollContainer) {
        
        // Функція перевірки видимості кнопок
        const checkScrollButtons = () => {
            const scrollTop = templateScrollContainer.scrollTop;
            const scrollHeight = templateScrollContainer.scrollHeight;
            const clientHeight = templateScrollContainer.clientHeight;

            // Логіка для кнопки "Вгору": показуємо, якщо прокрутили більше 100px
            if (scrollTop > 100) {
                scrollUpBtn.classList.add('visible');
            } else {
                scrollUpBtn.classList.remove('visible');
            }

            // Логіка для кнопки "Вниз": показуємо, якщо до низу більше 100px
            // scrollHeight - scrollTop - clientHeight = відстань до низу
            if (scrollHeight - scrollTop - clientHeight > 100) {
                scrollDownBtn.classList.add('visible');
            } else {
                scrollDownBtn.classList.remove('visible');
            }
        };

        // Слухаємо подію скролу 
        templateScrollContainer.addEventListener('scroll', checkScrollButtons);
        
        // Також перевіряємо при зміні розміру вікна або додаванні шаблонів
        window.addEventListener('resize', checkScrollButtons);
        // Запускаємо перевірку періодично (на випадок зміни контенту JS-ом)
        setInterval(() => { if (!document.hidden) checkScrollButtons(); }, 1000);

        let scrollAnimationId = null;

        function customSmoothScroll(container, targetY, duration) {
            if (scrollAnimationId) {
                cancelAnimationFrame(scrollAnimationId);
                scrollAnimationId = null;
            }

            const startY = container.scrollTop;
            const difference = targetY - startY;
            const startTime = performance.now();

            function step(currentTime) {
                let progress = (currentTime - startTime) / duration;
                if (progress > 1) progress = 1;

                // Формула для плавного гальмування в кінці
                const ease = 1 - Math.pow(1 - progress, 3);
                container.scrollTop = startY + difference * ease;

                if (progress < 1) {
                    scrollAnimationId = window.requestAnimationFrame(step);
                } else {
                    scrollAnimationId = null;
                }
            }
            scrollAnimationId = window.requestAnimationFrame(step);
        }

        templateScrollContainer.addEventListener('wheel', () => {
            if (scrollAnimationId) {
                cancelAnimationFrame(scrollAnimationId);
                scrollAnimationId = null;
            }
        }, { passive: true });

        // Клік "Вгору"
        scrollUpBtn.addEventListener('click', () => {
            // 800 - це швидкість прокрутки (мілісекунди).
            customSmoothScroll(templateScrollContainer, 0, 800); 
        });

        // Клік "Вниз"
        scrollDownBtn.addEventListener('click', () => {
            customSmoothScroll(templateScrollContainer, templateScrollContainer.scrollHeight, 800);
        });
        
        // Первинна перевірка
        checkScrollButtons();
    }
});

/* === ПРАВИЛЬНИЙ JS КАЛЬКУЛЯТОРА (З ПРІОРИТЕТАМИ ТА ІСТОРІЄЮ) === */

let calcCurrent = '0';
let calcExpression = []; 
let calcReset = false;
let calcHistory = [];
try {
    calcHistory = JSON.parse(localStorage.getItem('calcHistory') || '[]');
    if (!Array.isArray(calcHistory)) calcHistory = [];
} catch (e) {
    calcHistory = [];
}
let calcComputed = false;
let calcLastOp = null;
let calcLastOperand = null;

function fitCalcResultFont(display) {
    const MAX_SIZE = 36;
    const MIN_SIZE = 16;

    display.style.fontSize = MAX_SIZE + 'px';
    if (display.clientWidth <= 0) return;

    if (display.scrollWidth > display.clientWidth) {
        let size = Math.floor(MAX_SIZE * (display.clientWidth / display.scrollWidth));
        size = Math.max(MIN_SIZE, size);
        display.style.fontSize = size + 'px';

        // Точна підгонка на випадок похибки округлення ширини символів
        while (display.scrollWidth > display.clientWidth && size > MIN_SIZE) {
            size--;
            display.style.fontSize = size + 'px';
        }
    }
}

function calcUpdateDisplay() {
    const display = document.getElementById('calc-current-result');
    const prevDisplay = document.getElementById('calc-prev-operation');
    
    if (display) {
        display.innerText = calcCurrent.toString().replace('.', ',');
        fitCalcResultFont(display);

        // Під час введення бачимо останні цифри, а готовий результат показуємо з початку
        display.scrollLeft = calcReset ? 0 : display.scrollWidth;
    }
    
    if (prevDisplay) {
        let exprStr = calcExpression.join(' ').replace(/\*/g, '×').replace(/\//g, '÷');
        prevDisplay.innerText = exprStr;
        prevDisplay.scrollLeft = prevDisplay.scrollWidth;
    }
    
    startCalcAutoClearTimer();
}

function calcAppend(num) {
    if (calcCurrent === '0' || calcCurrent === 'Помилка' || calcReset) {
        calcCurrent = num === '.' ? '0.' : num;
        calcReset = false;
        calcComputed = false;
        calcLastOp = null;
        calcLastOperand = null;
    } else {
        if (num === '.' && calcCurrent.includes('.')) return;
        if (calcCurrent.length > 15) return;
        calcCurrent += num;
    }
    calcUpdateDisplay();
}

function calcAppendOperator(op) {
    if (calcCurrent === 'Помилка') return;
    calcLastOp = null;
    calcLastOperand = null;

    // Якщо ми тільки що натиснули "=" і починаємо новий вираз з результату
    if (calcExpression.length === 0 && calcReset && !calcComputed) {
        calcExpression.push(calcCurrent);
    } 
    // ВИПРАВЛЕНО: Якщо користувач ввів число АБО щойно обчислив %, √, x²
    else if (!calcReset || calcComputed) {
        calcExpression.push(calcCurrent);
    } 
    // ЗМІНА ЗНАКУ: Якщо натиснули один знак, а потім відразу інший (напр. "+" потім "*")
    else {
        if (calcExpression.length > 0 && isNaN(calcExpression[calcExpression.length - 1])) {
            calcExpression[calcExpression.length - 1] = op;
            calcUpdateDisplay();
            return;
        }
    }
    
    calcExpression.push(op);
    calcReset = true;
    calcComputed = false; // Після додавання знаку скидаємо прапорець
    calcUpdateDisplay();
}

function calcCalculate() {
    if (calcCurrent === 'Помилка') return;

    if (calcExpression.length === 0) {
        if (!calcLastOp || calcLastOperand === null) return;
        calcExpression = [calcCurrent, calcLastOp, calcLastOperand];
    } else {
        calcExpression.push(calcCurrent);
    }

    if (calcExpression.length >= 2) {
        calcLastOp = calcExpression[calcExpression.length - 2];
        calcLastOperand = calcExpression[calcExpression.length - 1];
    }

    const evalStr = calcExpression.join(' ');

    try {
        let result = Function('"use strict";return (' + evalStr + ')')();

        if (!isFinite(result) || isNaN(result)) {
            calcCurrent = "Помилка";
            calcLastOp = null;
            calcLastOperand = null;
        } else {
            result = parseFloat(result.toPrecision(12));
            const historyExpr = evalStr.replace(/\*/g, '×').replace(/\//g, '÷') + ' =';
            addToCalcHistory(historyExpr, result.toString());
            calcCurrent = result.toString();
        }
    } catch (e) {
        calcCurrent = "Помилка";
        calcLastOp = null;
        calcLastOperand = null;
    }

    calcExpression = [];
    calcReset = true;
    calcComputed = false;
    calcUpdateDisplay();
}

function calcClearEntry() {
    if (calcCurrent === 'Помилка' || calcExpression.length === 0) {
        calcClear();
        return;
    }
    calcCurrent = '0';
    calcReset = false;
    calcComputed = false;
    calcUpdateDisplay();
}

function calcReciprocal() {
    if (calcCurrent === 'Помилка') return;
    calcLastOp = null;
    calcLastOperand = null;

    const val = parseFloat(calcCurrent);
    if (val === 0) {
        calcCurrent = "Помилка";
    } else {
        const raw = 1 / val;
        if (!isFinite(raw) || isNaN(raw)) {
            calcCurrent = "Помилка";
        } else {
            const res = parseFloat(raw.toPrecision(12));
            addToCalcHistory(`1/(${val}) =`, res.toString());
            calcCurrent = res.toString();
        }
    }

    calcReset = true;
    calcComputed = true;
    calcUpdateDisplay();
}

function calcToggleSign() {
    if (calcCurrent === 'Помилка' || calcCurrent === '0') return;
    calcLastOp = null;
    calcLastOperand = null;
    calcCurrent = calcCurrent.startsWith('-')
        ? calcCurrent.slice(1)
        : '-' + calcCurrent;
    calcUpdateDisplay();
}

function calcSquare() {
    if (calcCurrent === 'Помилка') return;
    const val = parseFloat(calcCurrent);
    const raw = Math.pow(val, 2);

    if (!isFinite(raw) || isNaN(raw)) {
        calcCurrent = "Помилка";
    } else {
        const res = parseFloat(raw.toPrecision(12));
        addToCalcHistory(`sqr(${val}) =`, res.toString());
        calcCurrent = res.toString();
    }

    calcReset = true;
    calcComputed = true;
    calcUpdateDisplay();
}

function calcRoot() {
    if (calcCurrent === 'Помилка') return;
    calcLastOp = null;
    calcLastOperand = null;

    const val = parseFloat(calcCurrent);
    if (val < 0) {
        calcCurrent = "Помилка";
    } else {
        const res = parseFloat(Math.sqrt(val).toPrecision(12));
        addToCalcHistory(`√(${val}) =`, res.toString());
        calcCurrent = res.toString();
    }
    calcReset = true;
    calcComputed = true;
    calcUpdateDisplay();
}

function calcPercent() {
    if (calcCurrent === 'Помилка') return;
    const current = parseFloat(calcCurrent);
    let res;

    if (calcExpression.length >= 2) {
        const lastOp = calcExpression[calcExpression.length - 1];
        if (lastOp === '+' || lastOp === '-') {
            const baseExpr = calcExpression.slice(0, -1).join(' ');
            const baseVal = Function('"use strict";return (' + baseExpr + ')')();
            res = isFinite(baseVal) ? baseVal * (current / 100) : current / 100;
        } else {
            res = current / 100;
        }
    } else {
        res = current / 100;
    }

    res = parseFloat(res.toPrecision(12));
    calcCurrent = res.toString();
    calcReset = true;
    calcComputed = true;
    calcUpdateDisplay();
}

function calcClear() {
    calcCurrent = '0';
    calcExpression = [];
    calcReset = false;
    calcComputed = false;
    calcLastOp = null;
    calcLastOperand = null;
    calcUpdateDisplay();
}

function calcDelete() {
    if (calcCurrent === 'Помилка') {
        calcClear();
        return;
    }
    if (calcReset) {
        if (calcExpression.length === 0) calcClear();
        return;
    }
    if (calcCurrent.length === 1 || (calcCurrent.length === 2 && calcCurrent.startsWith('-'))) {
        calcCurrent = '0';
    } else {
        calcCurrent = calcCurrent.slice(0, -1);
    }
    calcUpdateDisplay();
}

function copyCalcResult() {
    if (calcCurrent === 'Помилка') return;
    const btn = document.querySelector('.calc-copy-btn');
    navigator.clipboard.writeText(calcCurrent.replace('.', ',')).then(() => {
        showCopyCheckmark(btn, 1200);
    }).catch(err => {
        console.error('Помилка копіювання:', err);
    });
}

/* === АВТООЧИЩЕННЯ ЕКРАНУ КАЛЬКУЛЯТОРА === */
let isCalcAutoClearEnabled = false;
let calcAutoClearTimeout = null;

function toggleCalcAutoClear() {
    const btn = document.getElementById('calc-auto-clear-btn');
    isCalcAutoClearEnabled = !isCalcAutoClearEnabled; 
    
    localStorage.setItem('calcAutoClearEnabled', isCalcAutoClearEnabled);
    btn.classList.toggle('active', isCalcAutoClearEnabled);
    
    if (!isCalcAutoClearEnabled && calcAutoClearTimeout) {
        clearTimeout(calcAutoClearTimeout);
    }
}

function loadCalcAutoClearState() {
    const savedState = localStorage.getItem('calcAutoClearEnabled');
    const btn = document.getElementById('calc-auto-clear-btn');
    
    if (savedState === 'true') {
        isCalcAutoClearEnabled = true;
        if (btn) btn.classList.add('active');
    } else {
        isCalcAutoClearEnabled = false;
        if (btn) btn.classList.remove('active');
    }
}

function startCalcAutoClearTimer() {
    if (!isCalcAutoClearEnabled) return;

    clearTimeout(calcAutoClearTimeout);

    if ((calcCurrent !== '0' || calcExpression.length > 0) && calcCurrent !== 'Помилка') {
        calcAutoClearTimeout = setTimeout(() => {
            if ((calcCurrent !== '0' || calcExpression.length > 0) && calcCurrent !== 'Помилка') {
                calcClear();
                showAutoClearSuccess();
            }
        }, 7000);
    }
}

function showAutoClearSuccess() {
    const btn = document.getElementById('calc-auto-clear-btn');
    const icon = document.getElementById('calc-auto-clear-icon');
    
    if (!btn || !icon) return;

    icon.className = 'fas fa-check';
    btn.classList.add('just-cleared');

    setTimeout(() => {
        icon.className = 'fas fa-eraser';
        btn.classList.remove('just-cleared');
    }, 1500);
}

/* === ЛОГІКА ІСТОРІЇ КАЛЬКУЛЯТОРА === */
function calcToggleHistory() {
    const panel = document.getElementById('calc-history-panel');
    panel.classList.toggle('open');
}

function addToCalcHistory(expression, result) {
    calcHistory.unshift({ op: expression, res: result });
    localStorage.setItem('calcHistory', JSON.stringify(calcHistory));
    if (calcHistory.length > 20) calcHistory.pop(); 
    renderCalcHistory();
}


function renderCalcHistory() {
    const list = document.getElementById('calc-history-list');
    if (!list) return;
    if (calcHistory.length === 0) {
        list.innerHTML = '<div class="hist-empty">Історії немає</div>';
        return;
    }

    list.innerHTML = calcHistory.map((item, index) => `
        <div class="hist-item" onclick="useCalcHistoryItem(${index})">
            <div class="hist-op">${escapeHtml(String(item.op || '').replace(/\./g, ','))}</div>
            <div class="hist-res">${escapeHtml(String(item.res || '').replace(/\./g, ','))}</div>
        </div>
    `).join('');
}

function useCalcHistoryItem(index) {
    const item = calcHistory[index];
    calcCurrent = item.res;
    calcExpression = [];
    calcReset = true;
    calcComputed = false;
    calcLastOp = null;
    calcLastOperand = null;
    calcUpdateDisplay();
    calcToggleHistory();
}

function calcClearHistory() {
    calcHistory = [];
    localStorage.setItem('calcHistory', JSON.stringify(calcHistory));
    renderCalcHistory();
}

//* === РОЗШИРЕНЕ УПРАВЛІННЯ З КЛАВІАТУРИ === */
document.addEventListener('keydown', (e) => {
    // 1. Працюємо, коли відкрита вкладка калькулятора або плаваючий калькулятор
    const calcTab = document.querySelector('.container[data-content="date-calculator"]');
    const calcPopover = document.getElementById('calc-popover');
    const isCalcTabActive = calcTab && calcTab.classList.contains('active');
    const isFloatingCalcActive = calcPopover && calcPopover.classList.contains('active');
    if (!isCalcTabActive && !isFloatingCalcActive) return;

    if (e.target.closest('#qn-popover')) return;

    // 2. Ігноруємо натискання, якщо фокус у полі вводу
    const activeTag = e.target.tagName;
    if (['INPUT', 'TEXTAREA', 'SELECT'].includes(activeTag) || e.target.isContentEditable) return;

    // 3. Швидке копіювання (Ctrl+C / Cmd+C), якщо не виділений текст на сторінці
    if ((e.ctrlKey || e.metaKey) && !e.altKey && ['c', 'C', 'с', 'С'].includes(e.key)) {
        if (window.getSelection()?.toString()) return;
        e.preventDefault();
        copyCalcResult();
        return;
    }

    // 4. Ігноруємо службові комбінації (Ctrl+-, Ctrl++, Alt+... тощо)
    if (e.ctrlKey || e.metaKey || e.altKey) return;

    // 5. Звичайні кнопки калькулятора
    if (e.key >= '0' && e.key <= '9') calcAppend(e.key);
    if (e.key === '.' || e.key === ',') calcAppend('.');

    if (e.key === '+') calcAppendOperator('+');
    if (e.key === '-') calcAppendOperator('-');
    if (e.key === '*' || e.key === 'x' || e.key === 'X') calcAppendOperator('*');
    if (e.key === '/') calcAppendOperator('/');

    if (e.key === 'Enter' || e.key === '=') {
        e.preventDefault();
        calcCalculate();
    }

    if (e.key === '%') calcPercent();

    if (e.key === 'Backspace') calcDelete();
    if (e.key === 'Escape') {
        const histPanel = document.getElementById('calc-history-panel');
        if (histPanel && histPanel.classList.contains('open')) {
            calcToggleHistory();
            return;
        }
        calcClear();
        return;
    }
    if (e.key === 'Delete') calcClear();
});

    /* === ПЛАВАЮЧИЙ КАЛЬКУЛЯТОР (ПЕРЕМІЩЕННЯ, ЗАКРІПЛЕННЯ, ДАТИ ЗЛІВА) === */
const CALC_STATE_KEY = 'calcWindowState';
let isFloatingCalcPinned = false;
let suppressCalcOutsideClick = false;
let calcLeftBeforeDates = null;
let calcDatesAnimTimer = null;

function bringFloatingWindowToFront(targetEl) {
    const qn = document.getElementById('qn-popover');
    const calc = document.getElementById('calc-popover');
    if (qn) qn.style.zIndex = (targetEl === qn) ? '9501' : '9500';
    if (calc) calc.style.zIndex = (targetEl === calc) ? '9501' : '9500';
}

function suppressFloatingOutsideClicks() {
    suppressQnOutsideClick = true;
    suppressCalcOutsideClick = true;
    setTimeout(() => {
        suppressQnOutsideClick = false;
        suppressCalcOutsideClick = false;
    }, 0);
}

function getDefaultFloatingPosition(popover, btn, otherPopover, fallbackHeight = 400) {
    const zoom = getBodyZoom();
    const rect = btn ? btn.getBoundingClientRect() : { right: 80, top: 200, height: 40 };
    const popWidth = popover.offsetWidth || 400;
    const popHeight = popover.offsetHeight || fallbackHeight;

    let rawLeft = (rect.right / zoom) + 14;
    let rawTop = (rect.top / zoom) + ((rect.height / zoom) / 2) - (popHeight / 2);

    if (otherPopover && otherPopover.classList.contains('active')) {
        const otherRect = otherPopover.getBoundingClientRect();
        const otherLeft = !isNaN(parseFloat(otherPopover.style.left)) ? parseFloat(otherPopover.style.left) : (otherRect.left / zoom);
        const otherTop = !isNaN(parseFloat(otherPopover.style.top)) ? parseFloat(otherPopover.style.top) : (otherRect.top / zoom);
        const otherWidth = otherPopover.offsetWidth || (otherRect.width / zoom);
        const otherHeight = otherPopover.offsetHeight || (otherRect.height / zoom);

        const overlaps =
            rawLeft < otherLeft + otherWidth &&
            rawLeft + popWidth > otherLeft &&
            rawTop < otherTop + otherHeight &&
            rawTop + popHeight > otherTop;

        if (overlaps) {
            const maxW = window.innerWidth / zoom;
            const rightCandidate = otherLeft + otherWidth + 14;
            const leftCandidate = otherLeft - popWidth - 14;

            if (rightCandidate + popWidth <= maxW - 10) {
                rawLeft = rightCandidate;
                rawTop = otherTop;
            } else if (leftCandidate >= 10) {
                rawLeft = leftCandidate;
                rawTop = otherTop;
            } else {
                rawLeft = otherLeft + 28;
                rawTop = otherTop + 28;
            }
        }
    }

    return clampFloatingPosition(popover, rawLeft, rawTop);
}

function getFloatingCalcState() {
    try {
        return JSON.parse(localStorage.getItem(CALC_STATE_KEY) || '{}') || {};
    } catch (e) {
        return {};
    }
}

function saveFloatingCalcState(patch) {
    const next = { ...getFloatingCalcState(), ...patch };
    localStorage.setItem(CALC_STATE_KEY, JSON.stringify(next));
}

function mountCalcToFloating() {
    const popoverFlex = document.getElementById('calc-popover-flex');
    const dateCol = document.querySelector('.date-calc-column');
    const stdCol = document.querySelector('.std-calc-column');
    if (!popoverFlex || !dateCol || !stdCol) return;
    if (popoverFlex.contains(stdCol)) return;

    const timerBtn = document.getElementById('auto-reset-button');
    const wasTimerRunning = timerBtn?.classList.contains('timer-running');

    popoverFlex.appendChild(dateCol);
    popoverFlex.appendChild(stdCol);

    if (wasTimerRunning && isAutoResetEnabled) startResetTimer();
    const resDisplay = document.getElementById('calc-current-result');
    if (resDisplay) fitCalcResultFont(resDisplay);
}

function mountCalcToTab() {
    const tabFlex = document.querySelector('.container[data-content="date-calculator"] .calc-flex-wrapper');
    const dateCol = document.querySelector('.date-calc-column');
    const stdCol = document.querySelector('.std-calc-column');
    if (!tabFlex || !dateCol || !stdCol) return;
    if (tabFlex.contains(stdCol)) return;

    const timerBtn = document.getElementById('auto-reset-button');
    const wasTimerRunning = timerBtn?.classList.contains('timer-running');

    tabFlex.appendChild(dateCol);
    tabFlex.appendChild(stdCol);

    if (wasTimerRunning && isAutoResetEnabled) startResetTimer();
    const resDisplay = document.getElementById('calc-current-result');
    if (resDisplay) fitCalcResultFont(resDisplay);
}

function setFloatingCalcDatesUI(datesOpen) {
    const popover = document.getElementById('calc-popover');
    const btn = document.getElementById('calc-dates-toggle-btn');
    popover?.classList.toggle('dates-open', Boolean(datesOpen));
    if (btn) {
        btn.classList.toggle('active', Boolean(datesOpen));
        btn.title = datesOpen ? 'Приховати калькулятор дат' : 'Показати калькулятор дат зліва';
    }
}

function setFloatingCalcPinnedUI(pinned) {
    isFloatingCalcPinned = Boolean(pinned);
    const popover = document.getElementById('calc-popover');
    const pinBtn = document.getElementById('calc-pin-btn');
    const header = popover?.querySelector('.calc-header-row');

    popover?.classList.toggle('is-pinned', isFloatingCalcPinned);
    if (header) {
        header.title = isFloatingCalcPinned ? 'Вікно закріплено (відкріпіть, щоб перемістити)' : 'Перетягніть вікно';
    }
    if (pinBtn) {
        pinBtn.classList.toggle('active', isFloatingCalcPinned);
        pinBtn.title = isFloatingCalcPinned ? 'Відкріпити вікно' : 'Закріпити на екрані';
    }
}

function toggleFloatingCalcDates() {
    const popover = document.getElementById('calc-popover');
    if (!popover || !popover.classList.contains('active')) return;

    const zoom = getBodyZoom();
    const rect = popover.getBoundingClientRect();
    const oldLeft = !isNaN(parseFloat(popover.style.left)) ? parseFloat(popover.style.left) : (rect.left / zoom);
    const oldTop = !isNaN(parseFloat(popover.style.top)) ? parseFloat(popover.style.top) : (rect.top / zoom);
    const oldWidth = popover.offsetWidth;
    const willOpen = !popover.classList.contains('dates-open');

    // Миттєво вимірюємо цільову ширину і позицію без візуального ривка
    popover.classList.add('no-dates-transition');
    setFloatingCalcDatesUI(willOpen);
    const newWidth = popover.offsetWidth;

    let targetLeft;
    if (willOpen) {
        targetLeft = (oldLeft + oldWidth) - newWidth;
        calcLeftBeforeDates = (targetLeft < 10) ? oldLeft : null;
    } else {
        targetLeft = (calcLeftBeforeDates !== null) ? calcLeftBeforeDates : ((oldLeft + oldWidth) - newWidth);
        calcLeftBeforeDates = null;
    }
    const pos = clampFloatingPosition(popover, targetLeft, oldTop);

    // Повертаємо поточний стан, щоб запустити синхронну CSS-анімацію
    setFloatingCalcDatesUI(!willOpen);
    void popover.offsetWidth;
    popover.classList.remove('no-dates-transition');

    clearTimeout(calcDatesAnimTimer);
    popover.classList.add('is-dates-animating');
    setFloatingCalcDatesUI(willOpen);
    popover.style.left = `${pos.left}px`;
    popover.style.top = `${pos.top}px`;

    calcDatesAnimTimer = setTimeout(() => {
        popover.classList.remove('is-dates-animating');
    }, 420);

    if (isFloatingCalcPinned) {
        saveFloatingCalcState({ datesOpen: willOpen, left: pos.left, top: pos.top });
    }
}

function toggleFloatingCalcPin() {
    const popover = document.getElementById('calc-popover');
    if (!popover || !popover.classList.contains('active')) return;

    const nextPinned = !isFloatingCalcPinned;
    setFloatingCalcPinnedUI(nextPinned);

    if (nextPinned) {
        const zoom = getBodyZoom();
        const rect = popover.getBoundingClientRect();
        const left = parseFloat(popover.style.left);
        const top = parseFloat(popover.style.top);

        saveFloatingCalcState({
            open: true,
            pinned: true,
            datesOpen: popover.classList.contains('dates-open'),
            left: !isNaN(left) ? left : Math.round(rect.left / zoom),
            top: !isNaN(top) ? top : Math.round(rect.top / zoom)
        });
    } else {
        saveFloatingCalcState({
            open: true,
            pinned: false,
            datesOpen: popover.classList.contains('dates-open'),
            left: null,
            top: null
        });
    }

    showNotification(
        nextPinned ? 'Калькулятор закріплено на екрані' : 'Калькулятор відкріплено',
        'info'
    );
}

function openFloatingCalc(event) {
    if (event) event.stopPropagation();

    const calcTab = document.querySelector('.container[data-content="date-calculator"]');
    if (calcTab && calcTab.classList.contains('active')) {
        showNotification('Калькулятор уже відкрито на цій вкладці', 'info');
        return;
    }

    const popover = document.getElementById('calc-popover');
    const btn = event?.currentTarget || document.getElementById('quick-tool-calc');
    if (!popover) return;

    if (popover.classList.contains('active')) {
        closeFloatingCalc();
        return;
    }

    const state = getFloatingCalcState();
    mountCalcToFloating();
    setFloatingCalcDatesUI(false);
    setFloatingCalcPinnedUI(Boolean(state.pinned));
    calcLeftBeforeDates = null;
    btn?.classList.add('active');

    const hasSavedPos = typeof state.left === 'number' && typeof state.top === 'number';
    const qnPopover = document.getElementById('qn-popover');

    const pos = hasSavedPos
        ? clampFloatingPosition(popover, state.left, state.top)
        : getDefaultFloatingPosition(popover, btn, qnPopover, 520);

    popover.style.transition = 'none';
    popover.style.top = `${pos.top}px`;
    popover.style.left = `${pos.left}px`;
    void popover.offsetWidth;
    popover.style.transition = '';
    bringFloatingWindowToFront(popover);
    popover.classList.add('active');
    saveFloatingCalcState({ open: true });
}

function closeFloatingCalc() {
    const popover = document.getElementById('calc-popover');

    let posPatch = {};
    if (isFloatingCalcPinned && popover && popover.classList.contains('dates-open')) {
        const zoom = getBodyZoom();
        const rect = popover.getBoundingClientRect();
        const oldLeft = !isNaN(parseFloat(popover.style.left)) ? parseFloat(popover.style.left) : (rect.left / zoom);
        const oldTop = !isNaN(parseFloat(popover.style.top)) ? parseFloat(popover.style.top) : (rect.top / zoom);
        const oldWidth = popover.offsetWidth;

        popover.classList.add('no-dates-transition');
        setFloatingCalcDatesUI(false);
        const newWidth = popover.offsetWidth;
        const targetLeft = (calcLeftBeforeDates !== null) ? calcLeftBeforeDates : ((oldLeft + oldWidth) - newWidth);
        const clamped = clampFloatingPosition(popover, targetLeft, oldTop);
        posPatch = { left: clamped.left, top: clamped.top };
        requestAnimationFrame(() => popover.classList.remove('no-dates-transition'));
    } else {
        setFloatingCalcDatesUI(false);
    }

    popover?.classList.remove('active');
    document.getElementById('quick-tool-calc')?.classList.remove('active');
    calcLeftBeforeDates = null;
    saveFloatingCalcState({ open: false, datesOpen: false, ...posPatch });
    mountCalcToTab();
}

function handleCalcFloatingOnTabSwitch(tabId) {
    const popover = document.getElementById('calc-popover');
    const calcBtn = document.getElementById('quick-tool-calc');
    if (!popover) return;

    if (tabId === 'date-calculator') {
        if (popover.classList.contains('active')) {
            popover.classList.remove('active');
            calcBtn?.classList.remove('active');
            if (!isFloatingCalcPinned) saveFloatingCalcState({ open: false });
        }
        mountCalcToTab();
        return;
    }

    const state = getFloatingCalcState();
    if (state.open && isFloatingCalcPinned) {
        mountCalcToFloating();
        setFloatingCalcDatesUI(Boolean(state.datesOpen));

        const hasCoords = typeof state.left === 'number' && typeof state.top === 'number';
        const pos = clampFloatingPosition(
            popover,
            hasCoords ? state.left : 90,
            hasCoords ? state.top : 120
        );

        popover.classList.add('no-transition');
        popover.style.left = `${pos.left}px`;
        popover.style.top = `${pos.top}px`;
        popover.classList.add('active');
        void popover.offsetWidth;
        calcBtn?.classList.add('active');
        requestAnimationFrame(() => popover.classList.remove('no-transition'));
    }
}

document.addEventListener('DOMContentLoaded', () => {
    const calcPopover = document.getElementById('calc-popover');
    if (!calcPopover) return;

    let isDraggingCalc = false;
    let dragStartMouseX = 0;
    let dragStartMouseY = 0;
    let dragStartLeft = 0;
    let dragStartTop = 0;

    calcPopover.addEventListener('mousedown', (e) => {
        bringFloatingWindowToFront(calcPopover);

        const header = e.target.closest('.calc-header-row');
        if (!header || isFloatingCalcPinned || e.button !== 0 || e.target.closest('button')) return;

        e.preventDefault();
        e.stopPropagation();

        const zoom = getBodyZoom();
        const rect = calcPopover.getBoundingClientRect();
        const parsedLeft = parseFloat(calcPopover.style.left);
        const parsedTop = parseFloat(calcPopover.style.top);

        dragStartLeft = !isNaN(parsedLeft) ? parsedLeft : (rect.left / zoom);
        dragStartTop = !isNaN(parsedTop) ? parsedTop : (rect.top / zoom);
        dragStartMouseX = e.clientX / zoom;
        dragStartMouseY = e.clientY / zoom;

        calcLeftBeforeDates = null;
        isDraggingCalc = true;
        calcPopover.classList.add('is-dragging');
    });

    window.addEventListener('mousemove', (e) => {
        if (!isDraggingCalc) return;
        const zoom = getBodyZoom();
        const dx = (e.clientX / zoom) - dragStartMouseX;
        const dy = (e.clientY / zoom) - dragStartMouseY;
        const pos = clampFloatingPosition(calcPopover, dragStartLeft + dx, dragStartTop + dy);

        calcPopover.style.left = `${pos.left}px`;
        calcPopover.style.top = `${pos.top}px`;
    });

    const stopCalcDrag = () => {
        if (!isDraggingCalc) return;
        isDraggingCalc = false;
        calcPopover.classList.remove('is-dragging');
        suppressFloatingOutsideClicks();
    };

    window.addEventListener('mouseup', stopCalcDrag);
    window.addEventListener('blur', stopCalcDrag);

    window.addEventListener('resize', () => {
        if (!calcPopover.classList.contains('active')) return;
        const left = parseFloat(calcPopover.style.left);
        const top = parseFloat(calcPopover.style.top);
        if (isNaN(left) || isNaN(top)) return;

        const pos = clampFloatingPosition(calcPopover, left, top);
        calcPopover.style.left = `${pos.left}px`;
        calcPopover.style.top = `${pos.top}px`;
        if (isFloatingCalcPinned) saveFloatingCalcState(pos);
    });

    // Відновлення закріпленого калькулятора після F5
    const savedCalcState = getFloatingCalcState();
    if (savedCalcState.open && savedCalcState.pinned) {
        setFloatingCalcPinnedUI(true);
        const calcTab = document.querySelector('.container[data-content="date-calculator"]');
        if (!calcTab || !calcTab.classList.contains('active')) {
            handleCalcFloatingOnTabSwitch(localStorage.getItem('activeTab') || 'login-generator');
        }
    }

    // Закриття по кліку поза вікном (тільки якщо не закріплений)
    document.addEventListener('click', (e) => {
        if (suppressCalcOutsideClick || !e.target.isConnected) return;
        if (
            calcPopover.classList.contains('active') &&
            !isFloatingCalcPinned &&
            !e.target.closest('#calc-popover, #qn-popover, #quick-tools-dock')
        ) {
            closeFloatingCalc();
        }
    });
});

// === РОЗУМНИЙ ПАРСЕР (ЧИТАЄ ЗНИЗУ ВГОРУ) ===
    let lastChangelogText = null;
    function initChangelog() {
                fetch('changelog.txt?v=' + Date.now(), { cache: 'no-store' })
            .then(response => {
                if (!response.ok) throw new Error("Файл не знайдено");
                return response.text();
            })
            .then(text => {
                if (text === lastChangelogText) return; // нічого не змінилось
                lastChangelogText = text;

                // 1. Розбиваємо весь текст на рядки
                const lines = text.split('\n').map(l => l.trim()).filter(l => l);
                
                // 2. Групуємо рядки у "блоки версій"
                let versions = [];
                let currentVer = null;

                lines.forEach(line => {
                    // Перевіряємо, чи це заголовок версії (наприклад "v1.0")
                    if (line.match(/^v\d/i)) {
                        // Якщо вже збирали попередню версію, зберігаємо її
                        if (currentVer) versions.push(currentVer);
                        
                        // Починаємо нову версію
                        currentVer = {
                            title: line,
                            changes: []
                        };
                    } else if (currentVer) {
                        // Якщо це не заголовок, значить це опис змін — додаємо до поточної версії
                        currentVer.changes.push(line);
                    }
                });
                // Не забуваємо додати останню версію, яка була в циклі
                if (currentVer) versions.push(currentVer);

                // === МАГІЯ ТУТ ===
                // Якщо ви пишете нові версії ВНИЗУ файлу, нам треба перевернути масив,
                // щоб на сайті найновіша (остання в файлі) стала першою.
                // versions.reverse(); 

                // 3. Відображення (Рендеринг)
                const numEl = document.getElementById('ver-number');
                const dateEl = document.getElementById('ver-date');
                const listContainer = document.getElementById('ver-list');
                
                if (listContainer) listContainer.innerHTML = '';
                if (dateEl) dateEl.textContent = ''; // Ховаємо дату в шапці

                versions.forEach((ver, index) => {
                    // Першу (тепер вже найновішу) версію ставимо в заголовок пігулки
                    if (index === 0) {
                        if (numEl) numEl.textContent = ver.title;
                    } else {
                        // Інші версії відокремлюємо роздільником
                        const separator = document.createElement('li');
                        separator.style.display = 'block';
                        separator.innerHTML = `<div class="history-separator">${ver.title}</div>`;
                        listContainer.appendChild(separator);
                    }

                    // Виводимо зміни цієї версії
                    ver.changes.forEach(changeText => {
                        const li = document.createElement('li');
                        li.className = 'log-item';

                        const colonIndex = changeText.indexOf(':');
                        if (colonIndex > -1) {
                            const type = changeText.substring(0, colonIndex).trim().toUpperCase();
                            const desc = changeText.substring(colonIndex + 1).trim();

                            let badgeClass = 'upd';
                            if (type === 'NEW') badgeClass = 'new';
                            if (type === 'FIX') badgeClass = 'fix';
                            if (type === 'DEL') badgeClass = 'fix';

                            li.innerHTML = `
                                <span class="badge ${badgeClass}">${type}</span>
                                <span>${desc}</span>
                            `;
                        } else {
    // Додаємо порожній span, щоб текст інструкції змістився вправо (у другу колонку сітки)
    li.innerHTML = `<span></span><span class="log-sub-description">${changeText}</span>`;
}
                        listContainer.appendChild(li);
                    });
                });
            })
            .catch(err => {
                                console.warn(err);
                if (lastChangelogText !== null) return; // не ламаємо вже показаний changelog
                document.getElementById('ver-number').textContent = "v?.?";
            });
    }


    document.addEventListener('DOMContentLoaded', initChangelog);

// === КЕРУВАННЯ БОКОВИМИ ПІГУЛКАМИ ===
document.addEventListener('DOMContentLoaded', () => {
    const allPills = document.querySelectorAll('.version-pill, .extension-pill');

    // Створюємо зручну функцію для закриття пігулки + скидання скролу
    const closePill = (pill) => {
        if (pill.classList.contains('is-open')) {
            pill.classList.remove('is-open');
            // Чекаємо 400мс (поки вікно плавно згортається) і повертаємо скрол на нуль
            setTimeout(() => {
                pill.scrollTop = 0;
            }, 160);
        }
    };

    document.addEventListener('click', (e) => {
        // 1. Шукаємо, чи був клік всередині пігулки взагалі
        const clickedPill = e.target.closest('.version-pill, .extension-pill');

        if (clickedPill) {
            // Перевіряємо, чи ця пігулка зараз відкрита
            const isOpen = clickedPill.classList.contains('is-open');
            
            // Перевіряємо, чи клік припав САМЕ НА ІКОНКУ
            const clickedIcon = e.target.closest('.version-emoji, .extension-emoji');

            if (isOpen) {
                // Якщо пігулка ВЖЕ ВІДКРИТА...
                if (clickedIcon) {
                    // ...і ми клікнули по іконці -> ЗАКРИВАЄМО її
                    closePill(clickedPill);
                }
                // Якщо клікнули не по іконці (а по тексту, скролу, кнопці) -> нічого не робимо (залишається відкритою)
                
            } else {
                // Якщо пігулка БУЛА ЗАКРИТА -> закриваємо всі інші
                allPills.forEach(p => closePill(p));
                // Відкриваємо натиснуту
                clickedPill.classList.add('is-open');
            }
            
        } else {
            // 2. Якщо клік був ЗА МЕЖАМИ пігулок (по фону сайту) -> закриваємо всі
            allPills.forEach(p => closePill(p));
        }
    });
});


document.addEventListener('DOMContentLoaded', () => {
    const themeToggle = document.getElementById('themeToggle');
    const body = document.body;

    // 1. Перевіряємо, чи зберіг користувач темну тему раніше
    if (localStorage.getItem('theme') === 'dark') {
        body.classList.add('dark');
    }

    // 2. Логіка перемикання при кліку
    themeToggle.addEventListener('click', () => {
        // Перемикаємо клас .dark на body
        body.classList.toggle('dark');
        
        // Зберігаємо вибір
        if (body.classList.contains('dark')) {
            localStorage.setItem('theme', 'dark');
        } else {
            localStorage.setItem('theme', 'light');
        }
    });
});

// ==========================================
// ПАНЕЛЬ ШВИДКИХ ІНСТРУМЕНТІВ
// ==========================================
document.addEventListener('DOMContentLoaded', () => {
    const dock = document.getElementById('quick-tools-dock');
    const panel = document.getElementById('quick-tools-panel');
    const toggleBtn = document.getElementById('quick-tools-toggle');
    const notesBtn = document.getElementById('quick-tool-notes');
    const calcBtn = document.getElementById('quick-tool-calc');

    if (!dock || !toggleBtn) return;

    // Відновлюємо стан (відкрита/закрита) без ривка при завантаженні
    if (localStorage.getItem('quickToolsOpen') === 'true') {
        dock.classList.add('no-transition', 'open');
        if (panel) panel.classList.add('no-transition');
        requestAnimationFrame(() => {
            dock.classList.remove('no-transition');
            if (panel) panel.classList.remove('no-transition');
        });
    }

    toggleBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        const isOpen = dock.classList.toggle('open');
        localStorage.setItem('quickToolsOpen', isOpen);
    });

    if (panel) {
        panel.addEventListener('click', (e) => {
            if (!dock.classList.contains('open')) {
                e.stopPropagation();
                const isOpen = dock.classList.toggle('open');
                localStorage.setItem('quickToolsOpen', isOpen);
            }
        });
    }

    if (notesBtn) {
        notesBtn.addEventListener('click', (e) => openQuickNotes(e));
    }

    if (calcBtn) {
        calcBtn.addEventListener('click', (e) => openFloatingCalc(e));
    }
});

/* =========================================
   ЛОГІКА ШВИДКИХ НОТАТОК (POPOVER) + РЕДАГУВАННЯ
   ========================================= */
let currentActiveQnBtn = null;
let editingNoteIndex = -1; // -1 означає "додаємо нову", інакше - індекс нотатки, яку редагуємо
let qnCloseTimer = null;

const QN_STATE_KEY = 'qnWindowState';
const QN_MIN_WIDTH = 340;
const QN_MAX_WIDTH = 760;
const QN_MIN_HEIGHT = 280;
const QN_MAX_HEIGHT = 760;
let isQuickNotesPinned = false;
let suppressQnOutsideClick = false;

function getBodyZoom() {
    const z = parseFloat(getComputedStyle(document.body).zoom);
    return (z && isFinite(z) && z > 0) ? z : 1;
}

function getQuickNotesState() {
    try {
        return JSON.parse(localStorage.getItem(QN_STATE_KEY) || '{}') || {};
    } catch (e) {
        return {};
    }
}

function saveQuickNotesState(patch) {
    const next = { ...getQuickNotesState(), ...patch };
    localStorage.setItem(QN_STATE_KEY, JSON.stringify(next));
}

function clampFloatingPosition(el, left, top, margin = 10) {
    const zoom = getBodyZoom();
    const maxW = window.innerWidth / zoom;
    const maxH = window.innerHeight / zoom;
    const w = el.offsetWidth || 504;
    const h = el.offsetHeight || 360;

    return {
        left: Math.round(Math.min(Math.max(margin, left), Math.max(margin, maxW - w - margin))),
        top: Math.round(Math.min(Math.max(margin, top), Math.max(margin, maxH - h - margin)))
    };
}

function applyQuickNotesSavedSize(popover) {
    const state = getQuickNotesState();
    if (typeof state.width !== 'number' || typeof state.height !== 'number') return;

    const zoom = getBodyZoom();
    const maxW = window.innerWidth / zoom;
    const maxH = window.innerHeight / zoom;

    const w = Math.round(Math.min(Math.max(QN_MIN_WIDTH, state.width), Math.min(QN_MAX_WIDTH, maxW - 20)));
    const h = Math.round(Math.min(Math.max(QN_MIN_HEIGHT, state.height), Math.min(QN_MAX_HEIGHT, maxH - 20)));

    popover.classList.add('has-custom-size');
    popover.style.width = `${w}px`;
    popover.style.height = `${h}px`;
}

function setQuickNotesPinnedUI(pinned) {
    isQuickNotesPinned = Boolean(pinned);
    const popover = document.getElementById('qn-popover');
    const pinBtn = document.getElementById('qn-pin-btn');
    const header = popover?.querySelector('.qn-header');

    popover?.classList.toggle('is-pinned', isQuickNotesPinned);
    if (header) {
        header.title = isQuickNotesPinned ? 'Вікно закріплено (відкріпіть, щоб перемістити)' : 'Перетягніть вікно';
    }
    if (pinBtn) {
        pinBtn.classList.toggle('active', isQuickNotesPinned);
        pinBtn.title = isQuickNotesPinned ? 'Відкріпити вікно' : 'Закріпити на екрані';
    }
}

function toggleQuickNotesPin() {
    const popover = document.getElementById('qn-popover');
    if (!popover || !popover.classList.contains('active')) return;

    const nextPinned = !isQuickNotesPinned;
    setQuickNotesPinnedUI(nextPinned);

    if (nextPinned) {
        const zoom = getBodyZoom();
        const rect = popover.getBoundingClientRect();
        const left = parseFloat(popover.style.left);
        const top = parseFloat(popover.style.top);

        saveQuickNotesState({
            open: true,
            pinned: true,
            left: !isNaN(left) ? left : Math.round(rect.left / zoom),
            top: !isNaN(top) ? top : Math.round(rect.top / zoom)
        });
    } else {
        saveQuickNotesState({
            open: true,
            pinned: false,
            left: null,
            top: null
        });
    }

    showNotification(
        nextPinned ? 'Швидкі нотатки закріплено на екрані' : 'Швидкі нотатки відкріплено',
        'info'
    );
}

// 1. Відкрити вікно (на збереженому місці або поруч із панеллю/калькулятором)
function openQuickNotes(event) {
    if (event) event.stopPropagation();
    clearTimeout(qnCloseTimer);
    
    const popover = document.getElementById('qn-popover');
    const btn = event?.currentTarget || document.getElementById('quick-tool-notes');
    if (!popover) return;

    resetQuickNoteForm();

    if (popover.classList.contains('active')) {
        closeQuickNotes();
        return;
    }

    const state = getQuickNotesState();
    currentActiveQnBtn = btn;
    btn?.classList.add('active');
    applyQuickNotesSavedSize(popover);
    setQuickNotesPinnedUI(Boolean(state.pinned));
    loadQuickNotes();

    const hasSavedPos = typeof state.left === 'number' && typeof state.top === 'number';
    const calcPopover = document.getElementById('calc-popover');

    const pos = hasSavedPos
        ? clampFloatingPosition(popover, state.left, state.top)
        : getDefaultFloatingPosition(popover, btn, calcPopover, 360);

    popover.style.transition = 'none';
    popover.style.top = `${pos.top}px`;
    popover.style.left = `${pos.left}px`;
    void popover.offsetWidth;
    popover.style.transition = '';
    if (typeof bringFloatingWindowToFront === 'function') bringFloatingWindowToFront(popover);
    popover.classList.add('active');
    saveQuickNotesState({ open: true });

    setTimeout(() => document.getElementById('qn-input')?.focus(), 100);
}

// 2. Закрити вікно
function closeQuickNotes() {
    clearTimeout(qnCloseTimer);
    document.getElementById('qn-popover')?.classList.remove('active');
    document.getElementById('quick-tool-notes')?.classList.remove('active');
    saveQuickNotesState({ open: false });
    currentActiveQnBtn = null;
    resetQuickNoteForm();
}

// 4. Робота з даними
function loadQuickNotes() {
    quickNotesArray = JSON.parse(localStorage.getItem('quickNotesData') || '[]');
    // Захист від старих масивів-рядків
    quickNotesArray = quickNotesArray.map(n => typeof n === 'string' ? { id: generateUUID(), text: n, updatedAt: Date.now() } : n);
    renderQuickNotes();
}

// 5. ДОДАВАННЯ АБО ЗБЕРЕЖЕННЯ ВІДРЕДАГОВАНОЇ
function addQuickNote() {
    const input = document.getElementById('qn-input');
    const text = input.value;

    if (text.trim() === '') {
        showNotification("Текст не може бути порожнім!", 'error');
        return;
    }

    if (editingNoteIndex > -1) {
        quickNotesArray[editingNoteIndex].text = text;
        quickNotesArray[editingNoteIndex].updatedAt = Date.now();
        showNotification("Нотатку оновлено!", 'success');
        editingNoteIndex = -1;
    } else {
        quickNotesArray.unshift({ id: generateUUID(), text: text, updatedAt: Date.now() });
    }

    localStorage.setItem('quickNotesData', JSON.stringify(quickNotesArray));
    syncNotesToCloud();
    resetQuickNoteForm();
    renderQuickNotes();
}

// Повертає форму у стан "Додати нову"
function resetQuickNoteForm() {
    const input = document.getElementById('qn-input');
    const btn = document.querySelector('.qn-add-btn');
    if (input && btn) {
        input.value = '';
        btn.innerHTML = 'Додати';
        btn.classList.remove('is-editing');
        editingNoteIndex = -1;
    }
}

// Відправка по Ctrl+Enter
document.getElementById('qn-input')?.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        addQuickNote();
    }
});

document.getElementById('qn-popover')?.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    e.stopPropagation();
    if (editingNoteIndex > -1) {
        resetQuickNoteForm();
        showNotification('Редагування скасовано', 'info');
    } else if (!isQuickNotesPinned) {
        closeQuickNotes();
    }
});

// 6. Скопіювати нотатку
function copyQuickNote(index, button) {
    const text = quickNotesArray[index].text;
    navigator.clipboard.writeText(text).then(() => {
        showCopyCheckmark(button, 1500);
        showNotification("Нотатку скопійовано!", 'success');

        if (!isQuickNotesPinned) {
            const openedForBtn = currentActiveQnBtn;
            clearTimeout(qnCloseTimer);
            qnCloseTimer = setTimeout(() => {
                if (currentActiveQnBtn === openedForBtn && !isQuickNotesPinned) {
                    closeQuickNotes();
                }
            }, 600);
        }
    }).catch(err => {
        console.error('Помилка копіювання:', err);
        showNotification('Помилка копіювання!', 'error');
    });
}

// 7. Почати редагування
function editQuickNote(index) {
    const input = document.getElementById('qn-input');
    const btn = document.querySelector('.qn-add-btn');
    input.value = quickNotesArray[index].text;
    btn.innerHTML = 'Зберегти';
    btn.classList.add('is-editing');
    editingNoteIndex = index;
    input.focus();
}

function deleteQuickNote(index) {
    if (!authStateResolved) {
        showNotification("Зачекайте, перевіряємо стан акаунта...", 'warning');
        return;
    }

    if (confirm("Видалити цю нотатку назавжди?")) {
        // Просто видаляємо з масиву
        quickNotesArray.splice(index, 1);
        
        // Перезаписуємо локальний кеш
        localStorage.setItem('quickNotesData', JSON.stringify(quickNotesArray));
        
        // Відправляємо новий стан у хмару
        syncNotesToCloud();
        
        if (editingNoteIndex === index) {
            resetQuickNoteForm();
        } else if (editingNoteIndex > index) {
            editingNoteIndex--;
        }
        renderQuickNotes();
    }
}

// 9. Відмалювати список
function renderQuickNotes() {
    const list = document.getElementById('qn-list');
    if (!list) return;
    list.innerHTML = '';
    
    quickNotesArray = JSON.parse(localStorage.getItem('quickNotesData') || '[]');
    quickNotesArray = quickNotesArray.map(n => typeof n === 'string' ? { id: generateUUID(), text: n, updatedAt: Date.now() } : n);

    if (quickNotesArray.length === 0) {
        list.innerHTML = '<div class="qn-empty">Тут поки пусто.<br><span>Додайте нотатку, і вона миттєво з\'явиться на всіх ваших пристроях ☁️</span></div>';
        return;
    }

    quickNotesArray.forEach((note, index) => {
        const item = document.createElement('div');
        item.className = 'qn-item';
        item.setAttribute('draggable', 'false');
        
        item.innerHTML = `
            <div class="qn-drag-handle" title="Потягніть, щоб перемістити"><i class="fa-solid fa-grip-vertical"></i></div>
            <div class="qn-text" data-id="${note.id}">${escapeHtml(note.text)}</div>
            <div class="qn-actions">
                <button class="qn-action-btn qn-copy-btn" onclick="copyQuickNote(${index}, this)" title="Копіювати"><i class="fa-solid fa-copy"></i></button>
                <button class="qn-action-btn qn-edit-btn" onclick="editQuickNote(${index})" title="Редагувати"><i class="fa-solid fa-pen"></i></button>
                <button class="qn-action-btn qn-del-btn" onclick="deleteQuickNote(${index})" title="Видалити"><i class="fa-solid fa-trash"></i></button>
            </div>
        `;

        // логіка drag & drop залишається (твоя звичайна)
        const dragHandle = item.querySelector('.qn-drag-handle');
        dragHandle.addEventListener('mousedown', (e) => {
            if (e.button === 0) item.setAttribute('draggable', 'true');
        });
        dragHandle.addEventListener('mouseup', () => item.setAttribute('draggable', 'false'));
        dragHandle.addEventListener('mouseleave', () => {
            if (!item.classList.contains('qn-dragging')) item.setAttribute('draggable', 'false');
        });

        item.addEventListener('dragstart', (e) => {
            if (item.getAttribute('draggable') === 'false') { e.preventDefault(); return; }
            e.dataTransfer.effectAllowed = 'move';
            setTimeout(() => item.classList.add('qn-dragging'), 0);
        });

        item.addEventListener('dragend', () => {
            item.classList.remove('qn-dragging');
            item.setAttribute('draggable', 'false');
            
            // Відновлюємо порядок масиву, зберігаючи оригінальний текст без спотворень
            const currentItems = [...list.querySelectorAll('.qn-text')];
            quickNotesArray = currentItems.map(el => {
                const existing = quickNotesArray.find(n => n.id === el.dataset.id);
                return existing
                    ? { ...existing, updatedAt: Date.now() }
                    : { id: el.dataset.id, text: el.textContent, updatedAt: Date.now() };
            });
            
            localStorage.setItem('quickNotesData', JSON.stringify(quickNotesArray));
            syncNotesToCloud();
            renderQuickNotes(); 
        });

        list.appendChild(item);
    });
}

// --- ЛОГІКА КОНТЕЙНЕРА ДЛЯ ПЕРЕТЯГУВАННЯ ШАБЛОНІВ ---
const templatesContainer = document.getElementById('templates-grid-wrapper');

if (templatesContainer) {
    templatesContainer.addEventListener('dragover', (e) => {
        // НАЙГОЛОВНІША ПЕРЕВІРКА: 
        // Якщо ми зараз тягнемо ТЕКСТ (тобто немає window.draggedTemplate),
        // ми просто повертаємо `return` БЕЗ `e.preventDefault()`. 
        // Завдяки цьому браузер спокійно переносить текст у нове місце.
        if (!window.draggedTemplate) {
            return;
        }

        // А от якщо ми тягнемо ШАБЛОН — тоді вже беремо керування на себе
        e.preventDefault(); 
        
        const placeholder = window.dragPlaceholder;
        if (!placeholder) return;

        const targetCard = e.target.closest('.template-field-group:not(.is-dragging)');
        
        if (!targetCard || targetCard === placeholder) return;

        const rect = targetCard.getBoundingClientRect();
        const isMouseOnLeftHalf = e.clientX < rect.left + rect.width / 2;
        const isMouseOnTopHalf = e.clientY < rect.top + rect.height / 2;

        const phRect = placeholder.getBoundingClientRect();
        const isSameRow = Math.abs(rect.top - phRect.top) < 30;

        // Логіка заміни (сортування)
        if (isSameRow) {
            if (isMouseOnLeftHalf) {
                if (placeholder.nextSibling !== targetCard) templatesContainer.insertBefore(placeholder, targetCard);
            } else {
                if (placeholder.previousSibling !== targetCard) templatesContainer.insertBefore(placeholder, targetCard.nextSibling);
            }
        } else {
            if (isMouseOnTopHalf) {
                if (placeholder.nextSibling !== targetCard) templatesContainer.insertBefore(placeholder, targetCard);
            } else {
                if (placeholder.previousSibling !== targetCard) templatesContainer.insertBefore(placeholder, targetCard.nextSibling);
            }
        }
    });

    document.addEventListener('dragend', () => {
        if (window.dragPlaceholder && window.dragPlaceholder.parentNode) {
            window.dragPlaceholder.remove();
        }
        window.draggedTemplate = null;
        window.dragPlaceholder = null;
    });
}

document.addEventListener('DOMContentLoaded', () => {
    const list = document.getElementById('qn-list');
    
    // Запам'ятовуємо позицію і напрямок миші, щоб зробити сортування чутливішим
    let lastY = 0;
    let isDraggingDown = false;
    
    if (list) {
        list.addEventListener('dragenter', (e) => {
            e.preventDefault();
            e.dataTransfer.dropEffect = 'move'; // Забороняємо червоний круг
        });

        list.addEventListener('dragover', (e) => {
            e.preventDefault();
            e.dataTransfer.dropEffect = 'move';
            
            const draggingItem = document.querySelector('.qn-dragging');
            if (!draggingItem) return;

            // Визначаємо, куди ми тягнемо мишку (вгору чи вниз), ігноруючи зупинки
            if (e.clientY !== lastY) {
                isDraggingDown = e.clientY > lastY;
                lastY = e.clientY;
            }

            const siblings = [...list.querySelectorAll('.qn-item:not(.qn-dragging)')];
            
            let nextSibling = siblings.find(sibling => {
                const box = sibling.getBoundingClientRect();
                
                // МАГІЯ ЧУТЛИВОСТІ (25% замість 50%)
                // Якщо тягнемо вниз — спрацьовує, коли зайшли на 25% зверху
                // Якщо тягнемо вгору — спрацьовує, коли зайшли на 25% знизу
                const threshold = isDraggingDown 
                    ? box.top + box.height * 0.25 
                    : box.top + box.height * 0.75;

                return e.clientY <= threshold;
            });

            // Захист від сіпання: міняємо тільки якщо позиція дійсно змінилась
            if (nextSibling !== draggingItem.nextSibling) {
                list.insertBefore(draggingItem, nextSibling);
            }
        });
    }

    // Перетягування вікна швидких нотаток за шапку
    const qnPopover = document.getElementById('qn-popover');
    const qnHeader = qnPopover?.querySelector('.qn-header');

    if (qnPopover && qnHeader) {
        let isDraggingQn = false;
        let dragStartMouseX = 0;
        let dragStartMouseY = 0;
        let dragStartLeft = 0;
        let dragStartTop = 0;

        qnPopover.addEventListener('mousedown', () => {
            if (typeof bringFloatingWindowToFront === 'function') bringFloatingWindowToFront(qnPopover);
        });

        qnHeader.addEventListener('mousedown', (e) => {
            if (isQuickNotesPinned || e.button !== 0 || e.target.closest('button')) return;
            e.preventDefault();
            e.stopPropagation();

            const zoom = getBodyZoom();
            const rect = qnPopover.getBoundingClientRect();
            const parsedLeft = parseFloat(qnPopover.style.left);
            const parsedTop = parseFloat(qnPopover.style.top);

            dragStartLeft = !isNaN(parsedLeft) ? parsedLeft : (rect.left / zoom);
            dragStartTop = !isNaN(parsedTop) ? parsedTop : (rect.top / zoom);
            dragStartMouseX = e.clientX / zoom;
            dragStartMouseY = e.clientY / zoom;

            isDraggingQn = true;
            qnPopover.classList.add('is-dragging');
        });

        window.addEventListener('mousemove', (e) => {
            if (!isDraggingQn) return;
            const zoom = getBodyZoom();
            const dx = (e.clientX / zoom) - dragStartMouseX;
            const dy = (e.clientY / zoom) - dragStartMouseY;
            const pos = clampFloatingPosition(qnPopover, dragStartLeft + dx, dragStartTop + dy);

            qnPopover.style.left = `${pos.left}px`;
            qnPopover.style.top = `${pos.top}px`;
        });

        const stopQnDrag = () => {
            if (!isDraggingQn) return;
            isDraggingQn = false;
            qnPopover.classList.remove('is-dragging');
            suppressFloatingOutsideClicks();

            if (isQuickNotesPinned) {
                saveQuickNotesState({
                    left: parseFloat(qnPopover.style.left),
                    top: parseFloat(qnPopover.style.top)
                });
            }
        };        

        window.addEventListener('mouseup', stopQnDrag);
        window.addEventListener('blur', stopQnDrag);

        // Зміна розміру вікна швидких нотаток за правий нижній кут
        const qnResizeHandle = qnPopover.querySelector('.resize-handle');
        if (qnResizeHandle) {
            let isResizingQn = false;
            let resizeStartMouseX = 0;
            let resizeStartMouseY = 0;
            let resizeStartW = 0;
            let resizeStartH = 0;

            qnResizeHandle.addEventListener('mousedown', (e) => {
                if (isQuickNotesPinned || e.button !== 0) return;
                e.preventDefault();
                e.stopPropagation();

                const zoom = getBodyZoom();
                resizeStartW = qnPopover.offsetWidth;
                resizeStartH = qnPopover.offsetHeight;
                resizeStartMouseX = e.clientX / zoom;
                resizeStartMouseY = e.clientY / zoom;

                isResizingQn = true;
                qnPopover.classList.add('is-resizing', 'has-custom-size');
            });

            window.addEventListener('mousemove', (e) => {
                if (!isResizingQn) return;
                const zoom = getBodyZoom();
                const maxW = window.innerWidth / zoom;
                const maxH = window.innerHeight / zoom;

                const currentLeft = parseFloat(qnPopover.style.left) || (qnPopover.getBoundingClientRect().left / zoom);
                const currentTop = parseFloat(qnPopover.style.top) || (qnPopover.getBoundingClientRect().top / zoom);

                const allowedMaxW = Math.min(QN_MAX_WIDTH, Math.max(QN_MIN_WIDTH, maxW - currentLeft - 10));
                const allowedMaxH = Math.min(QN_MAX_HEIGHT, Math.max(QN_MIN_HEIGHT, maxH - currentTop - 10));

                const dx = (e.clientX / zoom) - resizeStartMouseX;
                const dy = (e.clientY / zoom) - resizeStartMouseY;

                const newW = Math.round(Math.min(Math.max(QN_MIN_WIDTH, resizeStartW + dx), allowedMaxW));
                const newH = Math.round(Math.min(Math.max(QN_MIN_HEIGHT, resizeStartH + dy), allowedMaxH));

                qnPopover.style.width = `${newW}px`;
                qnPopover.style.height = `${newH}px`;
            });

            const stopQnResize = () => {
                if (!isResizingQn) return;
                isResizingQn = false;
                qnPopover.classList.remove('is-resizing');
                suppressFloatingOutsideClicks();

                saveQuickNotesState({
                    width: qnPopover.offsetWidth,
                    height: qnPopover.offsetHeight
                });
            };

            window.addEventListener('mouseup', stopQnResize);
            window.addEventListener('blur', stopQnResize);
        }

        // Корекція розміру та позиції при зміні розміру вікна браузера
        window.addEventListener('resize', () => {
            if (!qnPopover.classList.contains('active')) return;
            if (qnPopover.classList.contains('has-custom-size')) {
                const zoom = getBodyZoom();
                const maxW = window.innerWidth / zoom;
                const maxH = window.innerHeight / zoom;
                const clampedW = Math.round(Math.min(Math.max(QN_MIN_WIDTH, qnPopover.offsetWidth), Math.min(QN_MAX_WIDTH, maxW - 20)));
                const clampedH = Math.round(Math.min(Math.max(QN_MIN_HEIGHT, qnPopover.offsetHeight), Math.min(QN_MAX_HEIGHT, maxH - 20)));
                qnPopover.style.width = `${clampedW}px`;
                qnPopover.style.height = `${clampedH}px`;
                saveQuickNotesState({ width: clampedW, height: clampedH });
            }

            const left = parseFloat(qnPopover.style.left);
            const top = parseFloat(qnPopover.style.top);
            if (isNaN(left) || isNaN(top)) return;

            const pos = clampFloatingPosition(qnPopover, left, top);
            qnPopover.style.left = `${pos.left}px`;
            qnPopover.style.top = `${pos.top}px`;
            if (isQuickNotesPinned) saveQuickNotesState(pos);
        });

        // Відновлення закріплених нотаток після перезавантаження (F5)
        const savedQnState = getQuickNotesState();
        if (savedQnState.open && savedQnState.pinned) {
            applyQuickNotesSavedSize(qnPopover);
            loadQuickNotes();
            const hasCoords = typeof savedQnState.left === 'number' && typeof savedQnState.top === 'number';
            const pos = clampFloatingPosition(
                qnPopover,
                hasCoords ? savedQnState.left : 90,
                hasCoords ? savedQnState.top : 120
            );

            qnPopover.classList.add('no-transition');
            qnPopover.style.left = `${pos.left}px`;
            qnPopover.style.top = `${pos.top}px`;
            qnPopover.classList.add('active');
            void qnPopover.offsetWidth;

            setQuickNotesPinnedUI(true);
            const notesBtn = document.getElementById('quick-tool-notes');
            notesBtn?.classList.add('active');
            currentActiveQnBtn = notesBtn;

            requestAnimationFrame(() => qnPopover.classList.remove('no-transition'));
        }
    }

    // Закриття поп-апу по кліку поза ним (тільки якщо не закріплений)
    document.addEventListener('click', (e) => {
        if (suppressQnOutsideClick || !e.target.isConnected) return;
        const popover = document.getElementById('qn-popover');
        if (
            popover &&
            popover.classList.contains('active') &&
            !isQuickNotesPinned &&
            !e.target.closest('#qn-popover, #calc-popover, #quick-tools-dock')
        ) {
            closeQuickNotes();
        }
    });
});

// ==========================================
// УНІВЕРСАЛЬНИЙ ЕФЕКТ ХВИЛІ (RIPPLE EFFECT)
// ==========================================
const RIPPLE_SELECTOR = `
.quick-tool-btn, .quick-tools-toggle, .config-onu-mode-btn.active, .config-clear-fields-btn, .config-replace-mode-btn, .config-pon-onu-btn,
.config-show-signal-btn, .unified-pill:has(#login-google-btn:not(.auth-hidden)),
.variant-dropdown-item, .speed-dropdown-item, .add-tab-item,
.command-item, .sub-command-item, .tab-button, .olt-dropdown-item,
#login-autoclear-btn, .calc-action-button, .stepper-btn,
#auto-reset-button, .qn-add-btn, .btn-find,
.btn-replace, .btn-replace-all, .config-generate-btn,
#add-template-button, #import-templates-button, #export-templates-button,
#clear-all-templates-button, .regenerate-login-btn, .copy-login-btn,
.extension-download-btn, .scroll-nav-btn, .btn-replace-speed,
.hist-close-btn, .hist-item`;


document.addEventListener('mousedown', function (e) {
    if (e.button !== 0) return;                          // тільки ліва кнопка
    if (e.target.closest('.close-tab-btn')) return;      // не запускаємо хвилю при кліку по хрестику

    const btn = e.target.closest(RIPPLE_SELECTOR);
    if (!btn || btn.disabled) return;

    const rect = btn.getBoundingClientRect();
    const w = btn.offsetWidth, h = btn.offsetHeight;
    const zoom = w ? rect.width / w : 1;                 // враховує body { zoom }

    const x = (e.clientX - rect.left) / zoom;
    const y = (e.clientY - rect.top) / zoom;

    // радіус до найдальшого кута: хвиля накриває всю кнопку
    const radius = Math.hypot(Math.max(x, w - x), Math.max(y, h - y));

    const ripple = document.createElement('span');
    ripple.className = 'ripple';

    const wave = document.createElement('span');
    wave.className = 'ripple-wave';
    wave.style.width = wave.style.height = `${radius * 2}px`;
    wave.style.left = `${x - radius}px`;
    wave.style.top = `${y - radius}px`;

    ripple.appendChild(wave);
    btn.appendChild(ripple);
    void wave.offsetWidth; // фіксуємо початковий opacity: 1

    let released = false;
    const release = () => {
        if (released) return;
        released = true;

        window.removeEventListener('mouseup', release, true);
        window.removeEventListener('blur', release);
        window.removeEventListener('dragend', release, true);
        btn.removeEventListener('mouseleave', release);

        requestAnimationFrame(() => {
            wave.classList.add('is-leaving');
        });

        const cleanup = () => ripple.remove();
        wave.addEventListener('transitionend', cleanup, { once: true });
        setTimeout(cleanup, 400);
    };

    window.addEventListener('mouseup', release, true);
    window.addEventListener('blur', release);
    window.addEventListener('dragend', release, true);
    btn.addEventListener('mouseleave', release);
}, true);

document.addEventListener('DOMContentLoaded', () => {
    const listContainer = document.querySelector('.command-list');
    const outputContainer = document.getElementById('command-output');
    
    if (!listContainer || !outputContainer) return;

    // Створюємо фізичний елемент для лінії
    const divider = document.createElement('div');
    divider.id = 'dynamic-center-divider';
    divider.className = 'dynamic-center-divider';
    divider.style.pointerEvents = 'none'; // лінія не перехоплює кліки
    
    // Робимо контейнер зі скролом відносним, щоб лінія горталась разом з ним
    listContainer.style.position = 'relative';

    function updateDivider() {
        // Перевіряємо, чи включені 2 колонки і чи ми не на мобільному
                if (outputContainer.classList.contains('two-columns')) {
            
            // Якщо лінії ще немає в DOM - додаємо
            if (!divider.parentElement) {
                listContainer.appendChild(divider);
            }
            
                        // Спочатку стискаємо лінію, щоб вона не впливала на scrollHeight,
            // потім міряємо реальну висоту області прокрутки
            divider.style.height = '0px';
            const dividerTop = divider.offsetTop;
            divider.style.height = `${listContainer.scrollHeight - dividerTop}px`;

            // Прибираємо власні зміни стилю з черги observer, щоб не було циклу оновлень
            observer.takeRecords();
            
        } else {
            // Видаляємо лінію на мобільних пристроях або якщо це 1 колонка
            if (divider.parentElement) {
                divider.remove();
            }
        }
    }

    // 1. Слідкуємо за будь-якими змінами всередині списку (відкриття/закриття команд)
    const observer = new MutationObserver(() => {
        // Використовуємо requestAnimationFrame, щоб браузер встиг перерахувати висоту
        requestAnimationFrame(updateDivider);
    });

    observer.observe(listContainer, { 
        childList: true, 
        subtree: true, 
        attributes: true 
    });
    
    // 2. Слідкуємо за зміною розміру вікна
    window.addEventListener('resize', updateDivider);

    // Стежимо за розміром і списку, і самої області прокрутки: це ловить
    // анімацію ширини контейнера (GPON ↔ EPON), акордеон і зміну висоти картки
    const dividerResizeObserver = new ResizeObserver(() => updateDivider());
    dividerResizeObserver.observe(outputContainer);
    dividerResizeObserver.observe(listContainer);
    
    // 3. Додаткова перестраховка при кліках (оскільки акордеон має CSS-анімацію ~0.4с)
    listContainer.addEventListener('click', (e) => {
        if (e.target.closest('.command-item')) {
            setTimeout(updateDivider, 450); // Оновлюємо лінію після завершення анімації
        }
    });
    
    // Початковий виклик
    updateDivider();
});

function checkEmptyTemplatesState() {
    const gridWrapper = document.getElementById('templates-grid-wrapper');
    const emptyMessage = document.getElementById('empty-templates-message');
    const container = document.querySelector('.container[data-content="text-templates"]');
    
    if (!gridWrapper || !container) return;

    const isEmpty = gridWrapper.children.length === 0;

    // 1. Перевіряємо порожнечу (стан 1 і 2 проти стану 3)
    if (isEmpty) {
        gridWrapper.style.display = 'none';
        if (emptyMessage) emptyMessage.style.display = 'flex';
        container.classList.add('is-empty');
    } else {
        gridWrapper.style.display = '';
        if (emptyMessage) emptyMessage.style.display = 'none';
        container.classList.remove('is-empty');
    }

    // 2. Перевіряємо статус входу (стан 1 на 60% проти стану 2 на 70%)
    if (currentUser) {
        container.classList.add('is-logged-in');
    } else {
        container.classList.remove('is-logged-in');
    }
}

// =========================================================================
// === БЕЗЛІМІТНИЙ ДЕТЕКТОР ОНОВЛЕНЬ (HEADERS + ПЕРЕВІРКА ХЕШУ ВМІСТУ) ===
// =========================================================================
document.addEventListener('DOMContentLoaded', () => {
    const statusBtn = document.getElementById('site-status-btn');
    const dot = document.getElementById('site-status-dot');

    if (!statusBtn || !dot) return;

    // Якщо сайт відкрито як локальний файл на диску — перевірка не потрібна
    if (window.location.protocol === 'file:') {
        dot.className = 'site-status-dot status-green';
        statusBtn.title = 'Локальний режим (файл на ПК)';
        return;
    }

    let baselineStamp = 0;   // найновіший Last-Modified на момент завантаження
    let baselineHash = '';   // хеш вмісту HTML + CSS + JS поточної вкладки
    let newerHits = 0;       // скільки перевірок поспіль бачили реальну нову версію
    let lastVerifiedSameStamp = 0;
    let initialBuildTime = '';
    let isUpdateReady = false;
    let pollTimer = null;

    function hashText(str) {
        let h1 = 0x811c9dc5;
        let h2 = 0x9e3779b9;
        for (let i = 0; i < str.length; i++) {
            const c = str.charCodeAt(i);
            h1 = Math.imul(h1 ^ c, 0x01000193);
            h2 = Math.imul(h2 ^ c, 0x85ebca6b);
        }
        return (h1 >>> 0).toString(16) + ':' + (h2 >>> 0).toString(16);
    }

    function getWatchedUrls() {
        const pageUrl = window.location.href.split('#')[0];
        const assets = Array.from(document.querySelectorAll('script[src], link[rel="stylesheet"]'))
            .map(el => el.src || el.href)
            .filter(u => u && u.startsWith(window.location.origin) && !/\.txt(\?|$)/i.test(u));
        return Array.from(new Set([pageUrl, ...assets]));
    }

    function getMaxLastModified(responses) {
        const stamps = responses
            .map(r => new Date(r.headers.get('last-modified') || '').getTime())
            .filter(t => !isNaN(t));
        return stamps.length ? Math.max(...stamps) : 0;
    }

    // === ЗРУЧНЕ ФОРМАТУВАННЯ ДАТИ (БЕЗ СЕКУНД) ===
    function formatBuildDate(dateStr) {
        if (!dateStr) return '';
        const d = new Date(dateStr);
        if (isNaN(d.getTime())) return '';

        const now = new Date();
        const time = d.toLocaleTimeString('uk-UA', {
            hour: '2-digit',
            minute: '2-digit'
        });

        if (d.toDateString() === now.toDateString()) {
            return `сьогодні о ${time}`;
        }

        const yesterday = new Date(now);
        yesterday.setDate(now.getDate() - 1);
        if (d.toDateString() === yesterday.toDateString()) {
            return `вчора о ${time}`;
        }

        const datePart = d.toLocaleDateString('uk-UA', {
            day: '2-digit',
            month: '2-digit',
            year: 'numeric'
        });
        return `${datePart} о ${time}`;
    }

    statusBtn.addEventListener('click', async () => {
        if (isUpdateReady) {
            statusBtn.style.pointerEvents = 'none';

            try {
                const urls = getWatchedUrls();
                await Promise.all(urls.map(u => fetch(u, { cache: 'reload' }).catch(() => {})));
            } catch (e) {
                console.warn('Не вдалося оновити кеш перед перезавантаженням:', e);
            }

            window.location.reload();
        } else {
            const timeInfo = initialBuildTime ? ` (збірка від ${initialBuildTime})` : '';
            showNotification(`Сайт актуальний${timeInfo}`, "info");
        }
    });

    async function initBaseline() {
        try {
            const urls = getWatchedUrls();
            const responses = await Promise.all(urls.map(u => fetch(u, { cache: 'force-cache' })));
            if (responses.some(r => !r.ok)) {
                scheduleNextCheck(15000);
                return;
            }

            const bodies = await Promise.all(responses.map(r => r.text()));
            baselineHash = hashText(bodies.join('\n/*---*/\n'));
            baselineStamp = getMaxLastModified(responses);

            const formattedTime = baselineStamp ? formatBuildDate(new Date(baselineStamp).toUTCString()) : '';
            initialBuildTime = formattedTime;
            isUpdateReady = false;
            dot.className = 'site-status-dot status-green';
            statusBtn.title = formattedTime
                ? `Сайт оновлено • Збірка від ${formattedTime}`
                : 'Сайт оновлений до останньої версії';

            scheduleNextCheck(10000);
        } catch (err) {
            console.warn("Ініціалізація перевірки версії:", err);
            scheduleNextCheck(15000);
        }
    }

    async function checkServerVersion() {
        if (document.visibilityState !== 'visible') return;
        if (isUpdateReady) return;

        if (!baselineHash) {
            await initBaseline();
            return;
        }

        try {
            const urls = getWatchedUrls();
            const headResponses = await Promise.all(urls.map(u => {
                const sep = u.includes('?') ? '&' : '?';
                return fetch(`${u}${sep}_t=${Date.now()}`, {
                    method: 'HEAD',
                    cache: 'no-store'
                });
            }));

            if (headResponses.some(r => !r.ok)) { scheduleNextCheck(30000); return; }

            const headStamp = getMaxLastModified(headResponses);
if (
    (baselineStamp && headStamp && headStamp <= baselineStamp) ||
    (headStamp && headStamp === lastVerifiedSameStamp)
) {
    newerHits = 0;
    scheduleNextCheck(30000);
    return;
}

            // Дата змінилась (або відсутня) — перевіряємо реальний вміст файлів
            const getResponses = await Promise.all(urls.map(u => {
                const sep = u.includes('?') ? '&' : '?';
                return fetch(`${u}${sep}_t=${Date.now()}`, { cache: 'no-store' });
            }));

            if (getResponses.some(r => !r.ok)) { scheduleNextCheck(30000); return; }

            const bodies = await Promise.all(getResponses.map(r => r.text()));
            const currentHash = hashText(bodies.join('\n/*---*/\n'));
            const currentStamp = getMaxLastModified(getResponses) || headStamp;

            if (currentHash === baselineHash) {
    lastVerifiedSameStamp = currentStamp || headStamp;
    newerHits = 0;
    scheduleNextCheck(30000);
    return;
}

            // Вміст реально змінився
            if (!baselineStamp || !currentStamp || currentStamp >= baselineStamp) {
                newerHits++;
                if (newerHits >= 2) {
                    isUpdateReady = true;
                    dot.className = 'site-status-dot status-orange';
                    const formattedTime = currentStamp ? formatBuildDate(new Date(currentStamp).toUTCString()) : '';
                    const timeStr = formattedTime ? ` (нова збірка від ${formattedTime})` : '';
                    statusBtn.title = `Доступне оновлення!${timeStr}\nНатисніть сюди для оновлення сторінки (F5)`;
                    return;
                }
                scheduleNextCheck(10000);
                return;
            }

            newerHits = 0;
            scheduleNextCheck(30000);
        } catch (err) {
            console.warn("Перевірка версії:", err);
            scheduleNextCheck(30000);
        }
    }

    function scheduleNextCheck(delay) {
        clearTimeout(pollTimer);
        pollTimer = setTimeout(checkServerVersion, delay);
    }

    setTimeout(initBaseline, 1500);

    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') checkServerVersion();
    });
});

// Автопрокрутка тексту в полі вводу (універсальна, працює з будь-яким <input type="text">)
function enableOltAutoScroll(input) {
    if (!input || input._autoScrollInit) return;
    input._autoScrollInit = true;

    let timer = null;          // ЗМІНЕНО: тепер id від requestAnimationFrame
    let pauseTimer = null;
    let resizeDebounce = null;
    let isHovered = false;
    let isFocused = false;
    let dir = 1;
    let lastTs = 0;            // ДОДАНО
    let pos = 0;               // ДОДАНО
    const SPEED = 40;          // ДОДАНО: px/с (як було: 1px кожні 25 мс)

    const isVisible = () =>
        document.visibilityState === 'visible' &&
        input.isConnected &&
        !!input.closest('.container.active') &&
        !!input.closest('.template-config-bar.active');

    // ЗМІНЕНО: cancelAnimationFrame замість clearInterval
    const stop = () => {
        if (timer) { cancelAnimationFrame(timer); timer = null; }
        if (pauseTimer) { clearTimeout(pauseTimer); pauseTimer = null; }
    };

    const getMax = () => input.scrollWidth - input.clientWidth;

    // ЗМІНЕНО: рух за часом (rAF) замість setInterval(tick, 25)
    const tick = (ts) => {
        timer = null;
        if (!isVisible()) { stop(); return; }
        if (isHovered || isFocused) return;

        const max = getMax();
        if (max <= 2) {
            input.scrollLeft = 0;
            stop();
            return;
        }

        const dt = Math.max(0, Math.min(ts - lastTs, 50)); // захист від стрибка після паузи
        lastTs = ts;
        pos = Math.max(0, Math.min(max, pos + dir * SPEED * dt / 1000));
        input.scrollLeft = pos;

        if ((dir === 1 && pos >= max) || (dir === -1 && pos <= 0)) {
            pauseTimer = setTimeout(() => {
                pauseTimer = null;
                dir = -dir;
                resume();
            }, 1200);
            return;
        }

        timer = requestAnimationFrame(tick);
    };

    // ЗМІНЕНО: запускає rAF-цикл
    const resume = () => {
        if (isHovered || isFocused || !isVisible()) { stop(); return; }

        if (getMax() <= 2) {
            input.scrollLeft = 0;
            stop();
            return;
        }

        if (timer) cancelAnimationFrame(timer);
        pos = input.scrollLeft;
        lastTs = performance.now();
        timer = requestAnimationFrame(tick);
    };

    const restart = (delay = 400) => {
        stop();
        input.scrollLeft = 0;
        dir = 1;
        if (!isVisible()) return;
        pauseTimer = setTimeout(() => {
            pauseTimer = null;
            resume();
        }, delay);
    };

    // === СТЕЖИМО ЗА ЗМІНОЮ ШИРИНИ ПОЛЯ (РЕСАЙЗ ШАБЛОНУ) ===
    let prevWidth = 0;
    const resizeObserver = new ResizeObserver(entries => {
        if (!input.isConnected) {
            resizeObserver.disconnect();
            stop();
            return;
        }

        const currentWidth = entries[0].contentRect.width;
        if (Math.abs(currentWidth - prevWidth) < 2) return;
        prevWidth = currentWidth;

        if (isFocused) return;

        // Debounce: чекаємо, поки користувач закінчить тягнути край
        clearTimeout(resizeDebounce);
        resizeDebounce = setTimeout(() => {
            if (isFocused || !input.isConnected) return;

            stop();
            const max = getMax();

            if (max <= 2) {
                // Текст помістився — прокрутка не потрібна
                input.scrollLeft = 0;
            } else {
                // Текст не влазить — коригуємо позицію і запускаємо заново
                if (input.scrollLeft > max) input.scrollLeft = max;
                if (input.scrollLeft <= 0) dir = 1;
                if (!isHovered) {
                    pauseTimer = setTimeout(() => {
                        pauseTimer = null;
                        resume();
                    }, 300);
                }
            }
        }, 120);
    });
    resizeObserver.observe(input);

    // Фокус / редагування
    input.addEventListener('focus', () => {
        isFocused = true;
        stop();
        input.scrollLeft = 0;
    });

    input.addEventListener('blur', () => {
        isFocused = false;
        restart(400);
    });

    // Пауза при наведенні
    input.addEventListener('mouseenter', () => {
        isHovered = true;
        stop();
    });

    // Продовження руху, коли прибрали мишку
    input.addEventListener('mouseleave', () => {
        isHovered = false;
        if (isFocused) return;

        const max = getMax();
        if (input.scrollLeft <= 0) dir = 1;
        else if (input.scrollLeft >= max) dir = -1;

        stop();
        pauseTimer = setTimeout(() => {
            pauseTimer = null;
            resume();
        }, 500);
    });

    // Для вибору зі списку: закриває введення і перезапускає прокрутку
    input._startScroll = () => {
        input.blur();
        restart(400);
    };

    // Для програмної зміни тексту (input.value = '...'): перезапускає прокрутку без blur
    input._refreshScroll = () => {
        if (!isFocused) restart(400);
    };
}

// === АВТООНОВЛЕННЯ ДАНИХ З TXT-ФАЙЛІВ (без перезавантаження сторінки) ===
function refreshDataFiles() {
    if (document.visibilityState !== 'visible') return;
    loadCommandsFromFile();
    loadOltConfigs();
    initChangelog();
}
setInterval(refreshDataFiles, 30000); // кожні 30 секунд
document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') refreshDataFiles();
});