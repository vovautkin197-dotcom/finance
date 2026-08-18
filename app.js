/*
 * Mini App: платёжный календарь.
 *
 * Данные приходят из Apps Script. Здесь нет ни секретов, ни бизнес-правил —
 * только отображение и формы. Всё, что касается денег, считает сервер:
 * иначе одна и та же сумма считалась бы в двух местах по-разному.
 */

'use strict';

// Адрес развёртывания Apps Script. Не секрет: доступ защищён подписью Telegram.
var АДРЕС_API = 'https://script.google.com/macros/s/AKfycbxy8VN7p3BPdWdy-7C7JLsoPSR0YP2KDvZbznBgG7KcJ3DdVafXML1Ig_KATtKVC59v/exec';

var tg = window.Telegram ? window.Telegram.WebApp : null;

var состояние = {
  год: 0,
  месяц: 0,
  кэшМесяцев: {},
  // Растёт при каждом переключении: ответ на устаревший запрос отбрасываем.
  номерЗапроса: 0,
  валюта: '₽',
  счета: [],
  категории: [],
  дни: {},
  пользователь: null,
  тип: 'расход',
  правим: null
};

var МЕСЯЦЫ = ['январь', 'февраль', 'март', 'апрель', 'май', 'июнь',
  'июль', 'август', 'сентябрь', 'октябрь', 'ноябрь', 'декабрь'];
var МЕСЯЦЫ_РОД = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня',
  'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];

// ---------- память между сеансами ----------

/*
 * Данные прошлого сеанса в localStorage.
 *
 * Запрос к Apps Script стоит около 2,4 секунды, и ускорить это нельзя:
 * так устроен ответ через переадресацию. Зато можно его не ждать — показать
 * календарь прошлого сеанса сразу, а свежие данные подставить, когда придут.
 *
 * Обязательное условие: пока данные устаревшие, об этом видно на экране.
 * Молча показывать вчерашние суммы в финансовой системе нельзя — по ним
 * принимают решения.
 */
var КЛЮЧ_ХРАНИЛИЩА = 'финансы:сеанс:1';
var ХРАНИТЬ_МЕСЯЦЕВ = 6;

function прочитатьХранилище() {
  try {
    var сырое = localStorage.getItem(КЛЮЧ_ХРАНИЛИЩА);
    if (!сырое) return null;
    var данные = JSON.parse(сырое);
    if (!данные || !данные.refs || !данные.месяцы) return null;
    return данные;
  } catch (e) {
    return null; // приватный режим или переполнение — просто работаем без кэша
  }
}

function записатьХранилище() {
  try {
    // Держим только последние месяцы: место в localStorage не бесконечно.
    var ключи = Object.keys(состояние.кэшМесяцев).slice(-ХРАНИТЬ_МЕСЯЦЕВ);
    var месяцы = {};
    ключи.forEach(function (к) { месяцы[к] = состояние.кэшМесяцев[к]; });

    localStorage.setItem(КЛЮЧ_ХРАНИЛИЩА, JSON.stringify({
      время: Date.now(),
      refs: {
        categories: состояние.категории,
        accounts: состояние.счета,
        currency: состояние.валюта,
        user: состояние.пользователь
      },
      месяцы: месяцы
    }));
  } catch (e) {
    console.warn('Не удалось сохранить данные сеанса: ' + e);
  }
}

function показатьДавность(время) {
  var отметка = элемент('отметка-давности');
  if (!время) {
    отметка.hidden = true;
    return;
  }
  var д = new Date(время);
  var ч = String(д.getHours()).padStart(2, '0');
  var м = String(д.getMinutes()).padStart(2, '0');
  отметка.textContent = 'Данные от ' + ч + ':' + м + ', обновляю…';
  отметка.hidden = false;
}

// ---------- обращение к серверу ----------

/*
 * Запрос уходит с Content-Type: text/plain намеренно. При application/json
 * браузер сначала шлёт предварительный запрос OPTIONS, который Apps Script
 * обрабатывать не умеет, и вызов падает ещё до нашего кода.
 */
function запрос(действие, данные, попытка) {
  var тело = Object.assign({
    action: действие,
    initData: tg ? tg.initData : ''
  }, данные || {});

  return fetch(АДРЕС_API, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify(тело),
    redirect: 'follow'
  }).then(function (ответ) {
    if (!ответ.ok) throw new Error('Сервер ответил ' + ответ.status);
    return ответ.json();
  }).then(function (данные) {
    if (!данные.ok) throw new Error(данные.error || 'Неизвестная ошибка');
    return данные;
  }).catch(function (e) {
    /*
     * Apps Script отвечает не напрямую, а переадресацией на одноразовый адрес.
     * Этот адрес иногда отдаёт 404 или обрывается — сбой сети, а не отказ
     * сервера, и со второй попытки проходит. Отказы по существу
     * («Доступ запрещён») повторять бессмысленно, их пропускаем сразу.
     */
    var сетевой = /Failed to fetch|Сервер ответил (404|500|502|503)|NetworkError|Load failed/i.test(e.message);
    if (сетевой && !попытка) {
      return new Promise(function (r) { setTimeout(r, 400); })
        .then(function () { return запрос(действие, данные, 1); });
    }
    throw e;
  });
}

// ---------- вспомогательное ----------

function деньги(число) {
  var n = Number(число) || 0;
  var строка = Math.abs(n).toLocaleString('ru-RU', {
    minimumFractionDigits: n % 1 === 0 ? 0 : 2,
    maximumFractionDigits: 2
  });
  return (n < 0 ? '−' : '') + строка + ' ' + состояние.валюта;
}

function кратко(число) {
  var n = Math.abs(Number(число) || 0);
  if (n >= 1000000) return Math.round(n / 100000) / 10 + 'м';
  if (n >= 10000) return Math.round(n / 1000) + 'т';
  if (n >= 1000) return (Math.round(n / 100) / 10) + 'т';
  return String(Math.round(n));
}

function ymd(дата) {
  var м = String(дата.getMonth() + 1).padStart(2, '0');
  var д = String(дата.getDate()).padStart(2, '0');
  return дата.getFullYear() + '-' + м + '-' + д;
}

function эмодзиКатегории(название, тип) {
  var найдено = состояние.категории.filter(function (к) {
    return к.name === название && (!тип || к.type === тип);
  });
  return найдено.length ? (найдено[0].emoji || '•') : '•';
}

function элемент(id) { return document.getElementById(id); }

function показать(id, видно) {
  элемент(id).hidden = !видно;
}

// ---------- отрисовка календаря ----------

function отрисоватьМесяц(данные) {
  состояние.дни = {};
  данные.days.forEach(function (д) { состояние.дни[д.date] = д; });
  состояние.счета = данные.accounts;

  элемент('название-месяца').textContent =
    МЕСЯЦЫ[данные.month - 1] + ' ' + данные.year;
  элемент('доступно').textContent = деньги(данные.available);

  элемент('итог-доходы').textContent = деньги(данные.totals.income);
  элемент('итог-расходы').textContent = деньги(данные.totals.expense);
  элемент('итог-план-доходы').textContent =
    данные.totals.planIncome ? 'план ' + деньги(данные.totals.planIncome) : '';
  элемент('итог-план-расходы').textContent =
    данные.totals.planExpense ? 'план ' + деньги(данные.totals.planExpense) : '';

  var сетка = элемент('календарь');
  сетка.textContent = '';

  var первое = new Date(данные.year, данные.month - 1, 1);
  // В России неделя начинается с понедельника, а getDay() считает от воскресенья.
  var сдвиг = (первое.getDay() + 6) % 7;
  var всегоДней = new Date(данные.year, данные.month, 0).getDate();

  for (var i = 0; i < сдвиг; i++) {
    var пусто = document.createElement('div');
    пусто.className = 'день день-пустой';
    сетка.appendChild(пусто);
  }

  for (var число = 1; число <= всегоДней; число++) {
    var дата = ymd(new Date(данные.year, данные.month - 1, число));
    сетка.appendChild(ячейкаДня(число, дата, данные.today));
  }
}

function ячейкаДня(число, дата, сегодня) {
  var д = состояние.дни[дата];
  var кнопка = document.createElement('button');
  кнопка.type = 'button';
  кнопка.className = 'день' + (дата === сегодня ? ' день-сегодня' : '');
  кнопка.dataset.дата = дата;
  кнопка.setAttribute('aria-label', 'День ' + число);

  var номер = document.createElement('span');
  номер.className = 'день-число';
  номер.textContent = число;
  кнопка.appendChild(номер);

  if (д) {
    var суммы = document.createElement('span');
    суммы.className = 'день-суммы';

    if (д.income) добавитьСумму(суммы, '+' + кратко(д.income), 'день-доход');
    if (д.expense) добавитьСумму(суммы, '−' + кратко(д.expense), 'день-расход');
    if (д.planIncome) добавитьСумму(суммы, '+' + кратко(д.planIncome), 'день-доход день-план');
    if (д.planExpense) добавитьСумму(суммы, '−' + кратко(д.planExpense), 'день-расход день-план');

    кнопка.appendChild(суммы);
  }

  кнопка.addEventListener('click', function () { открытьДень(дата); });
  return кнопка;
}

function добавитьСумму(родитель, текст, класс) {
  var с = document.createElement('span');
  с.className = класс;
  с.textContent = текст;
  родитель.appendChild(с);
}

// ---------- карточка дня ----------

function открытьДень(дата) {
  var д = состояние.дни[дата];
  var части = дата.split('-');
  элемент('день-заголовок').textContent =
    Number(части[2]) + ' ' + МЕСЯЦЫ_РОД[Number(части[1]) - 1];

  var список = элемент('день-операции');
  список.textContent = '';

  if (!д || !д.ops.length) {
    var пусто = document.createElement('p');
    пусто.className = 'пусто';
    пусто.textContent = 'Операций нет';
    список.appendChild(пусто);
  } else {
    д.ops.forEach(function (оп) { список.appendChild(строкаОперации(оп)); });
  }

  элемент('день-добавить').onclick = function () {
    закрытьШторки();
    открытьФорму(null, дата);
  };

  показать('шторка-день', true);
}

function строкаОперации(оп) {
  var кнопка = document.createElement('button');
  кнопка.type = 'button';
  кнопка.className = 'операция' + (оп.status === 'план' ? ' операция-план' : '');

  var эмодзи = document.createElement('span');
  эмодзи.className = 'операция-эмодзи';
  эмодзи.textContent = оп.type === 'перевод' ? '↔' : эмодзиКатегории(оп.category, оп.type);
  кнопка.appendChild(эмодзи);

  var текст = document.createElement('span');
  текст.className = 'операция-текст';

  var название = document.createElement('span');
  название.className = 'операция-название';
  название.textContent = оп.type === 'перевод'
    ? оп.account + ' → ' + оп.toAccount
    : (оп.category || 'Без категории');
  текст.appendChild(название);

  var мелочь = document.createElement('span');
  мелочь.className = 'операция-мелочь';
  var части = [оп.author, оп.account];
  if (оп.comment) части.push(оп.comment);
  if (оп.status === 'план') части.unshift('план');
  мелочь.textContent = части.filter(Boolean).join(' · ');
  текст.appendChild(мелочь);

  кнопка.appendChild(текст);

  var сумма = document.createElement('span');
  сумма.className = 'операция-сумма сумма-' + оп.type;
  var знак = оп.type === 'доход' ? '+' : (оп.type === 'перевод' ? '' : '−');
  сумма.textContent = знак + деньги(оп.sum);
  кнопка.appendChild(сумма);

  кнопка.addEventListener('click', function () {
    закрытьШторки();
    открытьФорму(оп, оп.date);
  });
  return кнопка;
}

// ---------- форма ----------

function открытьФорму(оп, дата) {
  состояние.правим = оп;
  элемент('форма-заголовок').textContent = оп ? 'Операция' : 'Новая операция';
  элемент('форма-ошибка').hidden = true;
  элемент('кнопка-удалить').hidden = !оп;

  выбратьТип(оп ? оп.type : 'расход');

  элемент('поле-сумма').value = оп ? оп.sum : '';
  элемент('поле-дата').value = оп ? оп.date : (дата || ymd(new Date()));
  элемент('поле-комментарий').value = оп ? оп.comment : '';
  элемент('поле-план').checked = оп ? оп.status === 'план' : false;

  заполнитьСчета(оп);
  заполнитьАвторов(оп);
  заполнитьКатегории(оп);

  показать('шторка-форма', true);
  if (!оп) setTimeout(function () { элемент('поле-сумма').focus(); }, 250);
}

function выбратьТип(тип) {
  состояние.тип = тип;
  document.querySelectorAll('.тип-кнопка').forEach(function (к) {
    к.classList.toggle('активна', к.dataset.тип === тип);
  });
  элемент('обёртка-категория').hidden = тип === 'перевод';
  элемент('обёртка-счёт-получатель').hidden = тип !== 'перевод';
  элемент('подпись-счёт').textContent = тип === 'перевод' ? 'Откуда' : 'Счёт';
  заполнитьКатегории(состояние.правим);
}

function заполнитьКатегории(оп) {
  var поле = элемент('поле-категория');
  поле.textContent = '';
  var подходящие = состояние.категории.filter(function (к) {
    return к.type === состояние.тип;
  });

  подходящие.forEach(function (к) {
    var пункт = document.createElement('option');
    пункт.value = к.name;
    пункт.textContent = (к.emoji || '') + ' ' + к.name;
    поле.appendChild(пункт);
  });

  if (оп && оп.category) поле.value = оп.category;
}

function заполнитьСчета(оп) {
  [['поле-счёт', оп ? оп.account : null], ['поле-счёт-получатель', оп ? оп.toAccount : null]]
    .forEach(function (пара) {
      var поле = элемент(пара[0]);
      поле.textContent = '';
      состояние.счета.forEach(function (с) {
        var пункт = document.createElement('option');
        пункт.value = с.name;
        пункт.textContent = (с.emoji || '') + ' ' + с.name;
        поле.appendChild(пункт);
      });
      if (пара[1]) поле.value = пара[1];
    });
}

/*
 * Автор из категории дохода. «Услуги Вероника» и «Зарплата Владимир» уже
 * содержат имя — спрашивать его второй раз незачем. Правку руками
 * не блокируем: доход Вероники может внести Владимир.
 */
function подставитьАвтора() {
  var выбрана = элемент('поле-категория').value;
  var найдена = состояние.категории.filter(function (к) {
    return к.name === выбрана && к.type === состояние.тип;
  });
  if (найдена.length && найдена[0].author) {
    элемент('поле-автор').value = найдена[0].author;
  }
}

function заполнитьАвторов(оп) {
  var поле = элемент('поле-автор');
  поле.textContent = '';
  var имена = [];
  состояние.категории.forEach(function (к) {
    if (к.author && имена.indexOf(к.author) === -1) имена.push(к.author);
  });
  if (состояние.пользователь && имена.indexOf(состояние.пользователь.name) === -1) {
    имена.unshift(состояние.пользователь.name);
  }

  имена.forEach(function (имя) {
    var пункт = document.createElement('option');
    пункт.value = имя;
    пункт.textContent = имя;
    поле.appendChild(пункт);
  });

  поле.value = оп ? оп.author : (состояние.пользователь ? состояние.пользователь.name : имена[0]);
}

function собратьФорму() {
  var сумма = String(элемент('поле-сумма').value).replace(',', '.').trim();
  if (!сумма || isNaN(Number(сумма)) || Number(сумма) <= 0) {
    throw new Error('Введите сумму больше нуля.');
  }

  var данные = {
    type: состояние.тип,
    sum: Number(сумма),
    account: элемент('поле-счёт').value,
    date: элемент('поле-дата').value,
    author: элемент('поле-автор').value,
    comment: элемент('поле-комментарий').value.trim(),
    status: элемент('поле-план').checked ? 'план' : 'факт'
  };

  if (состояние.тип === 'перевод') {
    данные.toAccount = элемент('поле-счёт-получатель').value;
    if (данные.toAccount === данные.account) {
      throw new Error('Счёт отправитель и получатель совпадают.');
    }
  } else {
    данные.category = элемент('поле-категория').value;
  }

  return данные;
}

function сохранить(событие) {
  событие.preventDefault();
  var кнопка = элемент('кнопка-сохранить');
  var ошибка = элемент('форма-ошибка');
  ошибка.hidden = true;

  var данные;
  try {
    данные = собратьФорму();
  } catch (e) {
    ошибка.textContent = e.message;
    ошибка.hidden = false;
    return;
  }

  кнопка.disabled = true;
  кнопка.textContent = 'Сохраняю…';

  var действие = состояние.правим ? 'update' : 'create';
  if (состояние.правим) данные.id = состояние.правим.id;

  запрос(действие, данные)
    .then(function () {
      если_есть_отклик();
      закрытьШторки();
      сброситьКэш();
      return загрузитьМесяц();
    })
    .catch(function (e) {
      ошибка.textContent = e.message;
      ошибка.hidden = false;
    })
    .then(function () {
      кнопка.disabled = false;
      кнопка.textContent = 'Сохранить';
    });
}

function удалить() {
  if (!состояние.правим) return;
  var подтвердить = function (да) {
    if (!да) return;
    запрос('delete', { id: состояние.правим.id })
      .then(function () {
        если_есть_отклик();
        закрытьШторки();
        сброситьКэш();
        return загрузитьМесяц();
      })
      .catch(function (e) { alert('Не получилось удалить: ' + e.message); });
  };

  if (tg && tg.showConfirm) tg.showConfirm('Удалить операцию?', подтвердить);
  else подтвердить(confirm('Удалить операцию?'));
}

function если_есть_отклик() {
  if (tg && tg.HapticFeedback) tg.HapticFeedback.notificationOccurred('success');
}

// ---------- счета ----------

function открытьСчета() {
  var список = элемент('список-счетов');
  список.textContent = '';

  состояние.счета.forEach(function (с) {
    var строка = document.createElement('div');
    строка.className = 'счёт';

    var эмодзи = document.createElement('span');
    эмодзи.textContent = с.emoji || '•';
    строка.appendChild(эмодзи);

    var имя = document.createElement('span');
    имя.className = 'счёт-имя';
    имя.textContent = с.name;
    if (!с.forecast) {
      var пометка = document.createElement('span');
      пометка.className = 'счёт-пометка';
      пометка.textContent = ' не в прогнозе';
      имя.appendChild(пометка);
    }
    строка.appendChild(имя);

    var остаток = document.createElement('span');
    остаток.className = 'счёт-остаток';
    остаток.textContent = деньги(с.balance);
    строка.appendChild(остаток);

    список.appendChild(строка);
  });

  показать('шторка-счета', true);
}

// ---------- загрузка ----------

function закрытьШторки() {
  ['шторка-день', 'шторка-форма', 'шторка-счета'].forEach(function (id) {
    элемент(id).hidden = true;
  });
  состояние.правим = null;
}

function ключМесяца(год, месяц) {
  return год + '-' + месяц;
}

/*
 * Загрузка месяца. Уже виденный месяц берём из памяти и рисуем мгновенно:
 * листание вперёд-назад — основное занятие в календаре, а данные при этом
 * не меняются. Кэш сбрасывается целиком после любой нашей записи.
 */
function загрузитьМесяц(тихо) {
  var ключ = ключМесяца(состояние.год, состояние.месяц);
  var сохранённое = состояние.кэшМесяцев[ключ];
  if (сохранённое) {
    отрисоватьМесяц(сохранённое);
    предзагрузитьСоседние();
    return Promise.resolve(сохранённое);
  }

  var мой = ++состояние.номерЗапроса;
  var год = состояние.год;
  var месяц = состояние.месяц;
  if (!тихо) показатьЗанятость(true);

  return запрос('month', { year: год, month: месяц })
    .then(function (данные) {
      состояние.кэшМесяцев[ключМесяца(год, месяц)] = данные;
      записатьХранилище();
      // Пока ответ шёл, пользователь мог пролистать дальше — тогда рисовать
      // этот месяц нельзя, иначе экран прыгнет назад.
      if (мой !== состояние.номерЗапроса) return данные;
      показатьЗанятость(false);
      отрисоватьМесяц(данные);
      предзагрузитьСоседние();
      return данные;
    })
    .catch(function (e) {
      if (мой === состояние.номерЗапроса) показатьЗанятость(false);
      throw e;
    });
}

/* Соседние месяцы подгружаем молча, чтобы листание было мгновенным. */
function предзагрузитьСоседние() {
  [-1, 1].forEach(function (шаг) {
    var год = состояние.год;
    var месяц = состояние.месяц + шаг;
    if (месяц > 12) { месяц = 1; год++; }
    if (месяц < 1) { месяц = 12; год--; }

    var ключ = ключМесяца(год, месяц);
    if (состояние.кэшМесяцев[ключ]) return;

    запрос('month', { year: год, month: месяц })
      .then(function (данные) {
        состояние.кэшМесяцев[ключ] = данные;
        // Сохраняем и предзагруженные месяцы: тогда следующее открытие
        // листается мгновенно в обе стороны, а не только по текущему месяцу.
        записатьХранилище();
      })
      .catch(function () { /* предзагрузка не обязана удаваться */ });
  });
}

function показатьЗанятость(занят) {
  элемент('название-месяца').classList.toggle('загружается', занят);
}

function сброситьКэш() {
  состояние.кэшМесяцев = {};
}

function сменитьМесяц(шаг) {
  состояние.месяц += шаг;
  if (состояние.месяц > 12) { состояние.месяц = 1; состояние.год++; }
  if (состояние.месяц < 1) { состояние.месяц = 12; состояние.год--; }
  // Название месяца меняем сразу, не дожидаясь данных: иначе нажатие
  // выглядит как «ничего не произошло».
  элемент('название-месяца').textContent =
    МЕСЯЦЫ[состояние.месяц - 1] + ' ' + состояние.год;
  загрузитьМесяц().catch(показатьОшибку);
}

function показатьОшибку(e) {
  элемент('загрузка').hidden = true;
  элемент('приложение').hidden = true;
  элемент('текст-ошибки').textContent = e.message;
  элемент('ошибка').hidden = false;
}

function запустить() {
  if (tg) {
    tg.ready();
    tg.expand();
  }

  var сейчас = new Date();
  состояние.год = сейчас.getFullYear();
  состояние.месяц = сейчас.getMonth() + 1;

  // Шаг 1. Показать прошлый сеанс — мгновенно, без обращения к сети.
  var прошлое = прочитатьХранилище();
  var показалиСразу = false;
  if (прошлое && прошлое.месяцы[ключМесяца(состояние.год, состояние.месяц)]) {
    состояние.категории = прошлое.refs.categories;
    состояние.счета = прошлое.refs.accounts;
    состояние.валюта = прошлое.refs.currency;
    состояние.пользователь = прошлое.refs.user;
    состояние.кэшМесяцев = прошлое.месяцы;

    отрисоватьМесяц(прошлое.месяцы[ключМесяца(состояние.год, состояние.месяц)]);
    показатьДавность(прошлое.время);
    элемент('загрузка').hidden = true;
    элемент('приложение').hidden = false;
    показалиСразу = true;
  }

  // Шаг 2. Получить свежие данные и заменить показанное.
  // Один запрос вместо двух: справочники и месяц приходят вместе.
  запрос('start', { year: состояние.год, month: состояние.месяц })
    .then(function (данные) {
      состояние.категории = данные.refs.categories;
      состояние.счета = данные.refs.accounts;
      состояние.валюта = данные.refs.currency;
      состояние.пользователь = данные.refs.user;

      // Прошлый сеанс заменяем целиком, а не дополняем: за это время
      // операции могли не только добавиться, но и исчезнуть.
      состояние.кэшМесяцев = {};
      состояние.кэшМесяцев[ключМесяца(состояние.год, состояние.месяц)] = данные.month;
      отрисоватьМесяц(данные.month);
      показатьДавность(null);

      элемент('загрузка').hidden = true;
      элемент('приложение').hidden = false;
      записатьХранилище();
      предзагрузитьСоседние();
    })
    .catch(function (e) {
      // Если прошлый сеанс уже на экране, ошибку показываем отметкой,
      // а не пустым экраном: работать со старыми данными лучше, чем никак.
      if (показалиСразу) {
        var отметка = элемент('отметка-давности');
        отметка.textContent = 'Не удалось обновить: ' + e.message;
        отметка.hidden = false;
        return;
      }
      показатьОшибку(e);
    });
}

// ---------- события ----------

document.addEventListener('DOMContentLoaded', function () {
  элемент('месяц-назад').addEventListener('click', function () { сменитьМесяц(-1); });
  элемент('месяц-вперёд').addEventListener('click', function () { сменитьМесяц(1); });
  элемент('кнопка-счетов').addEventListener('click', открытьСчета);
  элемент('кнопка-добавить').addEventListener('click', function () { открытьФорму(null, null); });
  элемент('форма').addEventListener('submit', сохранить);
  элемент('поле-категория').addEventListener('change', подставитьАвтора);
  элемент('кнопка-удалить').addEventListener('click', удалить);

  document.querySelectorAll('.тип-кнопка').forEach(function (к) {
    к.addEventListener('click', function () { выбратьТип(к.dataset.тип); });
  });

  document.querySelectorAll('[data-закрыть]').forEach(function (э) {
    э.addEventListener('click', закрытьШторки);
  });

  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') закрытьШторки();
  });

  запустить();
});
