// Countries, cities and categories.
// `ua` names are used for hashtags in the channel (posts are always Ukrainian).

export const COUNTRIES = [
  { code: 'UA', ua: 'Україна', ru: 'Украина', en: 'Ukraine',
    cities: [['Київ', 'Kyiv'], ['Харків', 'Kharkiv'], ['Одеса', 'Odesa'], ['Дніпро', 'Dnipro'],
             ['Львів', 'Lviv'], ['Запоріжжя', 'Zaporizhzhia'], ['Вінниця', 'Vinnytsia'], ['Кривий Ріг', 'Kryvyi Rih']] },
  { code: 'PL', ua: 'Польща', ru: 'Польша', en: 'Poland',
    cities: [['Варшава', 'Warsaw'], ['Краків', 'Kraków'], ['Вроцлав', 'Wrocław'], ['Гданськ', 'Gdańsk'],
             ['Познань', 'Poznań'], ['Лодзь', 'Łódź']] },
  { code: 'DE', ua: 'Німеччина', ru: 'Германия', en: 'Germany',
    cities: [['Берлін', 'Berlin'], ['Мюнхен', 'Munich'], ['Гамбург', 'Hamburg'], ['Франкфурт', 'Frankfurt'],
             ['Кельн', 'Cologne'], ['Дрезден', 'Dresden']] },
  { code: 'CZ', ua: 'Чехія', ru: 'Чехия', en: 'Czechia',
    cities: [['Прага', 'Prague'], ['Брно', 'Brno'], ['Острава', 'Ostrava'], ['Пльзень', 'Plzeň']] },
  { code: 'RO', ua: 'Румунія', ru: 'Румыния', en: 'Romania',
    cities: [['Бухарест', 'Bucharest'], ['Клуж-Напока', 'Cluj-Napoca'], ['Тімішоара', 'Timișoara'],
             ['Ясси', 'Iași'], ['Констанца', 'Constanța'], ['Брашов', 'Brașov']] },
  { code: 'IT', ua: 'Італія', ru: 'Италия', en: 'Italy',
    cities: [['Рим', 'Rome'], ['Мілан', 'Milan'], ['Неаполь', 'Naples'], ['Турин', 'Turin']] },
  { code: 'ES', ua: 'Іспанія', ru: 'Испания', en: 'Spain',
    cities: [['Мадрид', 'Madrid'], ['Барселона', 'Barcelona'], ['Валенсія', 'Valencia'], ['Аліканте', 'Alicante']] },
  { code: 'GB', ua: 'Велика Британія', ru: 'Великобритания', en: 'United Kingdom',
    cities: [['Лондон', 'London'], ['Манчестер', 'Manchester'], ['Бірмінгем', 'Birmingham'], ['Единбург', 'Edinburgh']] },
  { code: 'US', ua: 'США', ru: 'США', en: 'USA',
    cities: [['Нью-Йорк', 'New York'], ['Чикаго', 'Chicago'], ['Лос-Анджелес', 'Los Angeles'], ['Маямі', 'Miami']] },
  { code: 'CA', ua: 'Канада', ru: 'Канада', en: 'Canada',
    cities: [['Торонто', 'Toronto'], ['Монреаль', 'Montreal'], ['Ванкувер', 'Vancouver'], ['Калгарі', 'Calgary']] },
];

// price: single — одна сума; range — «від–до» (бюджет, зарплата); none — без ціни.
export const CATEGORIES = [
  { key: 'job',       tag: 'робота',        ua: '💼 Робота',          ru: '💼 Работа',            en: '💼 Job offer', price: 'range', pl: { ua: 'Зарплата', ru: 'Зарплата', en: 'Salary' } },
  { key: 'jobseek',   tag: 'шукаюроботу',   ua: '🔎 Шукаю роботу',    ru: '🔎 Ищу работу',        en: '🔎 Looking for job', price: 'range', pl: { ua: 'Бажана зарплата', ru: 'Желаемая зарплата', en: 'Desired salary' } },
  { key: 'housing',   tag: 'житло',         ua: '🏠 Житло',           ru: '🏠 Жильё',             en: '🏠 Housing', price: 'single', pl: { ua: 'Ціна', ru: 'Цена', en: 'Price' } },
  { key: 'houseseek', tag: 'шукаюжитло',    ua: '🔑 Шукаю житло',     ru: '🔑 Ищу жильё',         en: '🔑 Looking for housing', price: 'range', pl: { ua: 'Бюджет', ru: 'Бюджет', en: 'Budget' } },
  { key: 'services',  tag: 'послуги',       ua: '🛠 Послуги',         ru: '🛠 Услуги',            en: '🛠 Services', price: 'single', pl: { ua: 'Ціна', ru: 'Цена', en: 'Price' } },
  { key: 'sell',      tag: 'продам',        ua: '🏷 Продам',          ru: '🏷 Продам',            en: '🏷 For sale', price: 'single', pl: { ua: 'Ціна', ru: 'Цена', en: 'Price' } },
  { key: 'buy',       tag: 'куплю',         ua: '🛒 Куплю',           ru: '🛒 Куплю',             en: '🛒 Want to buy', price: 'range', pl: { ua: 'Бюджет', ru: 'Бюджет', en: 'Budget' } },
  { key: 'free',      tag: 'віддамдаром',   ua: '🎁 Віддам даром',    ru: '🎁 Отдам даром',       en: '🎁 Giving away', price: 'none', pl: { ua: '', ru: '', en: '' } },
  { key: 'auto',      tag: 'авто',          ua: '🚗 Авто',            ru: '🚗 Авто',              en: '🚗 Cars', price: 'single', pl: { ua: 'Ціна', ru: 'Цена', en: 'Price' } },
  { key: 'transport', tag: 'перевезення',   ua: '🚚 Перевезення',     ru: '🚚 Перевозки',         en: '🚚 Transport', price: 'single', pl: { ua: 'Ціна', ru: 'Цена', en: 'Price' } },
  { key: 'help',      tag: 'допомога',      ua: '🤝 Допомога',        ru: '🤝 Помощь',            en: '🤝 Help', price: 'none', pl: { ua: '', ru: '', en: '' } },
  { key: 'other',     tag: 'інше',          ua: '📦 Інше',            ru: '📦 Другое',            en: '📦 Other', price: 'single', pl: { ua: 'Ціна', ru: 'Цена', en: 'Price' } },
];

export function countryByCode(code) {
  return COUNTRIES.find((c) => c.code === code);
}

export function categoryByKey(key) {
  return CATEGORIES.find((c) => c.key === key);
}

// "Кривий Ріг" -> "#КривийРіг", "Клуж-Напока" -> "#КлужНапока"
export function hashtag(name) {
  return '#' + String(name).replace(/[\s\-'’ʼ`.,()]+/g, '');
}

// ── prices in UAH ──
// Stored as: 's:1800' | 'r:8000:12000' | 'r:8000:' | 'r::12000' | 'neg' | 'free' | 'none'

const fmtNum = (n) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, '\u202F');

export function parsePrice(text) {
  const t = String(text).toLowerCase();
  const nums = (t.match(/\d[\d\s.,]*/g) || [])
    .map((x) => Number(x.replace(/[\s.,]/g, '')))
    .filter((n) => n > 0 && n < 1e9);
  if (!nums.length || nums.length > 2) return null;
  const hasFrom = /(від|вiд|от|from|min)/.test(t);
  const hasTo = /(^|\s)(до|to|max)\b|(^|\s)до/.test(t);
  if (nums.length === 2) {
    const [a, b] = nums[0] <= nums[1] ? nums : [nums[1], nums[0]];
    return `r:${a}:${b}`;
  }
  if (hasFrom && !hasTo) return `r:${nums[0]}:`;
  if (hasTo && !hasFrom) return `r::${nums[0]}`;
  return `s:${nums[0]}`;
}

// Text for the post (Ukrainian). Old free-text prices are shown as typed.
export function priceText(p) {
  if (!p || p === 'none') return null;
  if (p === 'neg') return 'Договірна';
  if (p === 'free') return 'Безкоштовно';
  let m = /^s:(\d+)$/.exec(p);
  if (m) return `${fmtNum(m[1])} грн`;
  m = /^r:(\d*):(\d*)$/.exec(p);
  if (m) {
    if (m[1] && m[2]) return `${fmtNum(m[1])} – ${fmtNum(m[2])} грн`;
    if (m[1]) return `від ${fmtNum(m[1])} грн`;
    if (m[2]) return `до ${fmtNum(m[2])} грн`;
  }
  return p;
}

// ───────────── subcategories (required when posting) ─────────────
// [key, ua, ru, en]
const SUB_GROUPS = {
  work: [
    ['build', 'Будівництво і ремонт', 'Строительство и ремонт', 'Construction & renovation'],
    ['warehouse', 'Склад і логістика', 'Склад и логистика', 'Warehouse & logistics'],
    ['drivers', 'Водії і доставка', 'Водители и доставка', 'Drivers & delivery'],
    ['factory', 'Виробництво і заводи', 'Производство и заводы', 'Manufacturing & factories'],
    ['cleaning', 'Прибирання і клінінг', 'Уборка и клининг', 'Cleaning'],
    ['care', 'Догляд за людьми і дітьми', 'Уход за людьми и детьми', 'Care for people & kids'],
    ['horeca', 'Готелі, ресторани, кафе', 'Отели, рестораны, кафе', 'Hotels, restaurants, cafes'],
    ['sales', 'Продажі і магазини', 'Продажи и магазины', 'Sales & retail'],
    ['beauty', 'Краса і здоров’я', 'Красота и здоровье', 'Beauty & health'],
    ['agro', 'Сільське господарство', 'Сельское хозяйство', 'Agriculture'],
    ['it', 'IT і онлайн-робота', 'IT и онлайн-работа', 'IT & remote work'],
    ['office', 'Офіс і адміністрування', 'Офис и администрирование', 'Office & admin'],
    ['edu', 'Освіта і репетиторство', 'Образование и репетиторство', 'Education & tutoring'],
    ['parttime', 'Підробіток і разова робота', 'Подработка и разовая работа', 'Part-time & one-off jobs'],
    ['other', 'Інше', 'Другое', 'Other'],
  ],
  home: [
    ['room', 'Кімната', 'Комната', 'Room'],
    ['flat', 'Квартира', 'Квартира', 'Apartment'],
    ['house', 'Будинок', 'Дом', 'House'],
    ['bed', 'Ліжко-місце', 'Койко-место', 'Bed in shared room'],
    ['daily', 'Подобово', 'Посуточно', 'Short-term / daily'],
    ['commercial', 'Комерційне приміщення', 'Коммерческое помещение', 'Commercial space'],
    ['garage', 'Гараж і паркінг', 'Гараж и паркинг', 'Garage & parking'],
    ['other', 'Інше', 'Другое', 'Other'],
  ],
  goods: [
    ['phones', 'Телефони і планшети', 'Телефоны и планшеты', 'Phones & tablets'],
    ['computers', 'Комп’ютери і ноутбуки', 'Компьютеры и ноутбуки', 'Computers & laptops'],
    ['tvaudio', 'ТВ, аудіо, фото', 'ТВ, аудио, фото', 'TV, audio, photo'],
    ['appliances', 'Побутова техніка', 'Бытовая техника', 'Home appliances'],
    ['furniture', 'Меблі', 'Мебель', 'Furniture'],
    ['homegoods', 'Товари для дому', 'Товары для дома', 'Home goods'],
    ['clothes', 'Одяг і взуття', 'Одежда и обувь', 'Clothes & shoes'],
    ['kids', 'Дитячі товари', 'Детские товары', 'Kids’ goods'],
    ['toys', 'Іграшки', 'Игрушки', 'Toys'],
    ['sport', 'Спорт і відпочинок', 'Спорт и отдых', 'Sport & leisure'],
    ['bikes', 'Велосипеди і самокати', 'Велосипеды и самокаты', 'Bikes & scooters'],
    ['tools', 'Інструменти', 'Инструменты', 'Tools'],
    ['materials', 'Будматеріали', 'Стройматериалы', 'Building materials'],
    ['garden', 'Дача і сад', 'Дача и сад', 'Garden'],
    ['pets', 'Тварини і зоотовари', 'Животные и зоотовары', 'Pets & pet supplies'],
    ['books', 'Книги і навчання', 'Книги и учёба', 'Books & study'],
    ['beauty', 'Краса і здоров’я', 'Красота и здоровье', 'Beauty & health'],
    ['energy', 'Енергонезалежність', 'Энергонезависимость', 'Power & generators'],
    ['tickets', 'Квитки і купони', 'Билеты и купоны', 'Tickets & vouchers'],
    ['other', 'Інше', 'Другое', 'Other'],
  ],
  auto: [
    ['cars', 'Легкові авто', 'Легковые авто', 'Cars'],
    ['moto', 'Мото і скутери', 'Мото и скутеры', 'Motorbikes & scooters'],
    ['parts', 'Запчастини', 'Запчасти', 'Spare parts'],
    ['tyres', 'Шини і диски', 'Шины и диски', 'Tyres & wheels'],
    ['accessories', 'Аксесуари', 'Аксессуары', 'Accessories'],
    ['rent', 'Оренда авто', 'Аренда авто', 'Car rental'],
    ['other', 'Інше', 'Другое', 'Other'],
  ],
  transport: [
    ['passengers', 'Пасажирські поїздки', 'Пассажирские поездки', 'Passenger trips'],
    ['parcels', 'Посилки і передачі', 'Посылки и передачи', 'Parcels'],
    ['moving', 'Переїзди і вантажі', 'Переезды и грузы', 'Moving & cargo'],
    ['toukraine', 'Перевезення в Україну', 'Перевозки в Украину', 'Transport to Ukraine'],
    ['rideshare', 'Попутники', 'Попутчики', 'Ride sharing'],
    ['other', 'Інше', 'Другое', 'Other'],
  ],
  services: [
    ['beauty', 'Краса і манікюр', 'Красота и маникюр', 'Beauty & nails'],
    ['repair', 'Ремонт і будівництво', 'Ремонт и строительство', 'Renovation & building'],
    ['techrepair', 'Ремонт техніки', 'Ремонт техники', 'Device repair'],
    ['cleaning', 'Прибирання', 'Уборка', 'Cleaning'],
    ['translate', 'Переклади і документи', 'Переводы и документы', 'Translation & documents'],
    ['legal', 'Юридична допомога', 'Юридическая помощь', 'Legal help'],
    ['accounting', 'Бухгалтерія і податки', 'Бухгалтерия и налоги', 'Accounting & taxes'],
    ['tutors', 'Навчання і репетитори', 'Обучение и репетиторы', 'Lessons & tutors'],
    ['photo', 'Фото і відео', 'Фото и видео', 'Photo & video'],
    ['computer', 'Комп’ютерна допомога', 'Компьютерная помощь', 'Computer help'],
    ['nanny', 'Няня і догляд', 'Няня и уход', 'Nanny & care'],
    ['other', 'Інше', 'Другое', 'Other'],
  ],
  help: [
    ['humanitarian', 'Гуманітарна допомога', 'Гуманитарная помощь', 'Humanitarian aid'],
    ['volunteer', 'Волонтерство', 'Волонтёрство', 'Volunteering'],
    ['search', 'Пошук людей', 'Поиск людей', 'Finding people'],
    ['refugees', 'Консультації для біженців', 'Консультации для беженцев', 'Advice for refugees'],
    ['freeservices', 'Безкоштовні послуги', 'Бесплатные услуги', 'Free services'],
    ['other', 'Інше', 'Другое', 'Other'],
  ],
  other: [
    ['meet', 'Знайомства і спілкування', 'Знакомства и общение', 'Meeting people'],
    ['events', 'Події і зустрічі', 'События и встречи', 'Events & meetups'],
    ['lost', 'Загублено і знайдено', 'Потеряно и найдено', 'Lost & found'],
    ['other', 'Інше', 'Другое', 'Other'],
  ],
};
const CAT_GROUP = { job: 'work', jobseek: 'work', housing: 'home', houseseek: 'home', sell: 'goods', buy: 'goods', free: 'goods',
  auto: 'auto', transport: 'transport', services: 'services', help: 'help', other: 'other' };

export function subcatsOf(catKey) {
  return (SUB_GROUPS[CAT_GROUP[catKey]] || []).map(([key, ua, ru, en]) => ({ key, ua, ru, en }));
}
export function subcatByKey(catKey, subKey) {
  return subcatsOf(catKey).find((s) => s.key === subKey) || null;
}
// Hashtag for the channel post: "Побутова техніка" -> "#побутова_техніка" (the shared "Інше" gets no tag)
export function subcatTag(catKey, subKey) {
  const s = subcatByKey(catKey, subKey);
  if (!s || s.key === 'other') return '';
  return '#' + s.ua.toLowerCase().replace(/[’']/g, '').replace(/[,]/g, '').replace(/\s+/g, '_');
}
