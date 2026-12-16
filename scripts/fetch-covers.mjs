import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, '..');
const SEED_FILE = path.join(PROJECT_ROOT, 'src', 'data', 'seedBooks.ts');
const COVERS_DIR = path.join(PROJECT_ROOT, 'public', 'covers');

const UA_BROWSER =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36';

const MIN_BYTES = 3072; // > 3KB requirement

// Curated verified direct cover URLs (discovered via Google/official catalogs)
const MANUAL_COVER_URLS = {
  'read-01':
    'https://cdn-minio.mutolaa.com/media/books/2024/03/Nosiriddin_Rabg%CA%BBuziy._Qissasi_Rabg%CA%BBuziy.jpg',
  'plan-02':
    'https://cdn-minio.mutolaa.com/media/books/2024/03/Nosiriddin_Rabg%CA%BBuziy._Qissasi_Rabg%CA%BBuziy.jpg',
  'res-09':
    'https://assets.asaxiy.uz/product/main_image/desktop/6ac4f004c7f43.png',
  'comp-01':
    'https://assets.asaxiy.uz/product/main_image/desktop/6305c025d3647.jpg.webp',
  'comp-41':
    'https://cdn-minio.mutolaa.com/media/books/2025/10/Firdavs_O%CA%BBrinov._Noldan_milliongacha-_Startap_qanday_quriladi_shaxsiy_rivojlanish.jpg',
};

/**
 * Curated search hints per book ID:
 * - slugs: candidate slug fragments on mutolaa.com/sitemap.xml (studio 2:3 digital covers!)
 * - hilol: Uzbek Cyrillic/Latin queries for hilolnashr.uz (native 500x800 2:3 publisher covers!)
 * - intl: canonical international queries for Open Library & Apple Books (native 2:3 digital covers!)
 * - uz: Uzbek queries for Asaxiy fallback (auto-trimmed via sharp to clean 2:3!)
 * - tokens: STRICT title-focused tokens (no author-only collisions!)
 * - reject: substrings that must be rejected if present in candidate title/alt
 */
const BOOK_HINTS = {
  'read-01': {
    slugs: ['qissasi-rabg-uziy'],
    hilol: ['Қиссаси Рабғузий'],
    intl: ['Qisas al-Anbiya Rabghuzi'],
    uz: ['Qissasi Rabg‘uziy'],
    tokens: ['rabguz', 'рабғуз', 'рабгуз'],
  },
  'read-02': {
    slugs: ['tarixi-muhammadiy'],
    hilol: ['Тарихи Муҳаммадий'],
    intl: ['Tarixi Muhammadiy'],
    uz: ['Tarixi Muhammadiy'],
    tokens: ['tarixi muhammadiy', 'тарихи муҳаммадий'],
  },
  'plan-01': {
    slugs: ['farengeyt-bo-yicha-451', '451-daraja'],
    hilol: [],
    intl: ['Fahrenheit 451 Ray Bradbury'],
    uz: ['Farengeyt bo‘yicha 451 daraja'],
    tokens: ['451', 'fahrenheit', 'farengeyt'],
  },
  'plan-02': {
    slugs: ['qissasi-rabg-uziy'],
    hilol: ['Қиссаси Рабғузий'],
    intl: ['Qisas al-Anbiya Rabghuzi'],
    uz: ['Qissasi Rabg‘uziy'],
    tokens: ['rabguz', 'рабғуз', 'рабгуз'],
  },
  'plan-03': {
    slugs: ['propaganda'],
    hilol: [],
    intl: ['Propaganda Edward Bernays'],
    uz: ['Propaganda Edvard Berneys'],
    tokens: ['propaganda'],
  },
  'plan-04': {
    slugs: ['mo-minning-qalqoni'],
    hilol: ['Мўминнинг қалқони'],
    intl: ['Mominning qalqoni'],
    uz: ['Mo‘minning qalqoni'],
    tokens: ['qalqon', 'қалқон'],
  },
  'plan-05': {
    slugs: ['shaxmat-novellasi'],
    hilol: [],
    intl: ['Chess Story Stefan Zweig', 'The Royal Game Stefan Zweig'],
    uz: ['Shaxmat novellasi Stefan Sveyg'],
    tokens: ['shaxmat novella', 'chess story', 'royal game', 'schachnovelle'],
  },
  'plan-06': {
    slugs: ['kakku-uyasi-uzra-parvoz'],
    hilol: [],
    intl: ["One Flew Over the Cuckoo's Nest Ken Kesey"],
    uz: ['Kakku uyasi uzra parvoz'],
    tokens: ['kakku', 'cuckoo'],
  },
  'plan-07': {
    slugs: ['diplomatik-zabt-etish'],
    hilol: [],
    intl: ['Charm Offensive Joshua Kurlantzick'],
    uz: ['Diplomatik zabt etish'],
    tokens: ['diplomatik zabt', 'charm offensive'],
  },
  'plan-08': {
    slugs: ['oq-kema'],
    hilol: [],
    intl: ['The White Ship Chinghiz Aitmatov', 'The White Steamship Aitmatov'],
    uz: ['Oq kema Chingiz Aytmatov'],
    tokens: ['oq kema', 'white ship', 'white steamship'],
  },
  'plan-09': {
    slugs: ['buyuk-shaxmat-taxtasi'],
    hilol: [],
    intl: ['The Grand Chessboard Zbigniew Brzezinski'],
    uz: ['Buyuk shaxmat taxtasi'],
    tokens: ['shaxmat taxta', 'grand chessboard'],
  },
  'plan-10': {
    slugs: ['cho-qintirgan-ota'],
    hilol: [],
    intl: ['The Godfather Mario Puzo'],
    uz: ['Cho‘qintirgan ota Mario Pyuzo'],
    tokens: ['choqintirgan', 'godfather'],
  },
  'plan-11': {
    slugs: ['isrof'],
    hilol: ['Исроф'],
    intl: ['Isrof'],
    uz: ['Isrof Shayx Muhammad Sodiq'],
    tokens: ['isrof', 'исроф'],
  },
  'plan-12': {
    slugs: ['evrilish'],
    hilol: [],
    intl: ['The Metamorphosis Franz Kafka'],
    uz: ['Evrilish Frans Kafka'],
    tokens: ['evrilish', 'metamorphosis'],
  },
  'plan-13': {
    slugs: ['garov-anton', 'garov'],
    hilol: [],
    intl: ['The Bet Anton Chekhov'],
    uz: ['Garov Anton Chexov'],
    tokens: ['garov', 'the bet'],
  },
  'plan-14': {
    slugs: ['martin-iden'],
    hilol: [],
    intl: ['Martin Eden Jack London'],
    uz: ['Martin Iden Jek London'],
    tokens: ['martin iden', 'martin eden'],
  },
  'plan-15': {
    slugs: ['to-rt-ulus-tarixi'],
    hilol: [],
    intl: ['Tort ulus tarixi'],
    uz: ['To‘rt ulus tarixi Mirzo Ulug‘bek'],
    tokens: ['tort ulus', 'тўрт улус'],
  },
  'plan-16': {
    slugs: ['asos-ayzek', 'foundation'],
    hilol: [],
    intl: ['Foundation Isaac Asimov'],
    uz: ['Asos Ayzek Azimov'],
    tokens: ['foundation', 'asos'],
  },
  'plan-17': {
    slugs: ['qizil-ajdarho'],
    hilol: [],
    intl: ['Red Dragon Thomas Harris'],
    uz: ['Qizil ajdarho Tomas Harris'],
    tokens: ['red dragon', 'qizil ajdarho'],
  },
  'plan-18': {
    slugs: ['fozil-odamlar-shahri'],
    hilol: [],
    intl: ['Al-Farabi On the Perfect State'],
    uz: ['Fozil odamlar shahri Forobiy'],
    tokens: ['fozil odamlar', 'фозил одамлар', 'perfect state'],
  },
  'plan-19': {
    slugs: ['soccernomics'],
    hilol: [],
    intl: ['Soccernomics Simon Kuper'],
    uz: ['Soccernomics'],
    tokens: ['soccernomics'],
  },
  'plan-20': {
    slugs: ['boburnoma'],
    hilol: ['Бобурнома'],
    intl: ['The Baburnama Babur'],
    uz: ['Boburnoma'],
    tokens: ['boburnoma', 'бобурнома', 'baburnama'],
  },
  'plan-21': {
    slugs: ['mukoshafatul-qulub'],
    hilol: ['Мукошафатул қулуб'],
    intl: ['Mukashafat al-Qulub'],
    uz: ['Mukoshafatul qulub'],
    tokens: ['mukoshafat', 'мукошафат', 'mukashafat'],
  },
  'plan-22': {
    slugs: ['telba'],
    hilol: [],
    intl: ['The Idiot Fyodor Dostoevsky'],
    uz: ['Telba Dostoyevskiy'],
    tokens: ['telba', 'the idiot', 'idiot'],
  },
  'res-01': {
    slugs: ['muqaddima-ibn'],
    hilol: ['Муқаддима Ибн Халдун'],
    intl: ['The Muqaddimah Ibn Khaldun'],
    uz: ['Muqaddima Ibn Xaldun'],
    tokens: ['muqaddima', 'муқаддима', 'muqaddimah'],
  },
  'res-02': {
    slugs: ['qutadg-u-bilig'],
    hilol: [],
    intl: ['Wisdom of Royal Glory Kutadgu Bilig'],
    uz: ['Qutadg‘u bilig'],
    tokens: ['qutadgu', 'қутадғу', 'kutadgu', 'royal glory'],
  },
  'res-03': {
    slugs: ['kulayotgan-odam'],
    hilol: [],
    intl: ['The Man Who Laughs Victor Hugo'],
    uz: ['Kulayotgan odam Viktor Gyugo'],
    tokens: ['kulayotgan', 'man who laughs'],
  },
  'res-04': {
    slugs: ['navoiy-oybek', 'navoiy'],
    hilol: [],
    intl: ['Navoiy Oybek'],
    uz: ['Navoiy Oybek'],
    tokens: ['navoiy', 'навоий'],
  },
  'res-05': {
    slugs: ['qo-zichoqlar-sukunati'],
    hilol: [],
    intl: ['The Silence of the Lambs Thomas Harris'],
    uz: ['Qo‘zichoqlar sukunati Tomas Harris'],
    tokens: ['qozichoqlar', 'silence of the lambs'],
  },
  'res-06': {
    slugs: ['gannibal'],
    hilol: [],
    intl: ['Hannibal Thomas Harris'],
    uz: ['Gannibal Tomas Harris'],
    tokens: ['hannibal', 'gannibal'],
  },
  'res-07': {
    slugs: ['o-tkan-kunlar'],
    hilol: [],
    intl: ['Bygone Days Abdulla Qodiriy'],
    uz: ['O‘tkan kunlar Abdulla Qodiriy'],
    tokens: ['otkan kunlar', 'ўткан кунлар', 'bygone days'],
  },
  'res-08': {
    slugs: ['odamiylik-mulki'],
    hilol: ['Одамийлик мулки'],
    intl: ['Odamiylik mulki'],
    uz: ['Odamiylik mulki Tohir Malik'],
    tokens: ['odamiylik mulki', 'одамийлик мулки'],
  },
  'res-09': {
    slugs: ['ko-zingni-haromdan-asra', 'ko-zlaringni-haromdan-saqla'],
    hilol: ['Кўзингни ҳаромдан асра'],
    intl: [],
    uz: ['Ko‘zingni haromdan asra', 'Ko‘zlaringni haromdan saqla'],
    tokens: ['haromdan asra', 'haromdan saqla', 'ҳаромдан асра'],
  },
  'res-10': {
    slugs: ['yaralangan-qush'],
    hilol: [],
    intl: ['Incir Kuslari Sinan Akyuz'],
    uz: ['Yaralangan qush hamon uchmoqda'],
    tokens: ['yaralangan qush', 'incir'],
  },
  'comp-01': {
    slugs: ['1984-jorj', '1984'],
    hilol: [],
    intl: ['1984 George Orwell'],
    uz: ['1984 Jorj Oruell'],
    tokens: ['1984', 'nineteen eighty-four'],
  },
  'comp-02': {
    slugs: ['noldan-birga'],
    hilol: [],
    intl: ['Zero to One Peter Thiel'],
    uz: ['Noldan birga Piter Til'],
    tokens: ['noldan birga', 'zero to one'],
  },
  'comp-03': {
    slugs: ['g-arbiy-frontda'],
    hilol: [],
    intl: ['All Quiet on the Western Front Remarque'],
    uz: ['G‘arbiy frontda o‘zgarish yo‘q'],
    tokens: ['garbiy front', 'western front'],
  },
  'comp-04': {
    slugs: ['atom-odatlar'],
    hilol: [],
    intl: ['Atomic Habits James Clear'],
    uz: ['Atom odatlar Jeyms Klir'],
    tokens: ['atom odatlar', 'atomic habits'],
  },
  'comp-05': {
    slugs: ['armageddon'],
    hilol: [],
    intl: ['The Martian Chronicles Ray Bradbury', 'The Illustrated Man Ray Bradbury'],
    uz: ['Armageddon Rey Bredberi'],
    tokens: ['armageddon', 'martian chronicles', 'illustrated man'],
  },
  'comp-06': {
    slugs: ['g-olib-iroda'],
    hilol: [],
    intl: ['Genclerle Basbasa Ali Fuat Basgil'],
    uz: ['G‘olib iroda Ali Fuad Bashgil'],
    tokens: ['golib iroda', 'genclerle'],
  },
  'comp-07': {
    slugs: ['ikki-eshik-orasi'],
    hilol: [],
    intl: ['Ikki eshik orasi'],
    uz: ['Ikki eshik orasi O‘tkir Hoshimov'],
    tokens: ['ikki eshik', 'икки эшик'],
  },
  'comp-08': {
    slugs: ['molxona'],
    hilol: [],
    intl: ['Animal Farm George Orwell'],
    uz: ['Molxona Jorj Oruell'],
    tokens: ['molxona', 'animal farm'],
  },
  'comp-09': {
    slugs: ['men-bas-qil', 'bas-qil-ey-nafs'],
    hilol: ['Бас қил, эй нафс'],
    intl: ['Ben Fatih Duman'],
    uz: ['Men. Bas qil, ey nafs'],
    tokens: ['bas qil', 'ey nafs', 'бас қил'],
    reject: ['oshiqlar', 'sir'],
  },
  'comp-10': {
    slugs: ['til-ofatlari'],
    hilol: ['Тил офатлари'],
    intl: ['Til ofatlari'],
    uz: ['Til ofatlari Imom G‘azzoliy'],
    tokens: ['til ofat', 'тил офат'],
  },
  'comp-11': {
    slugs: ['puankare'],
    hilol: [],
    intl: ['Puankare'],
    uz: ['Puankare Abduqayum Yo‘ldoshev'],
    tokens: ['puankare', 'пуанкаре'],
  },
  'comp-12': {
    slugs: ['odam-bo-lish-qiyin'],
    hilol: [],
    intl: ['Odam bolish qiyin'],
    uz: ['Odam bo‘lish qiyin O‘lmas Umarbekov'],
    tokens: ['odam bolish', 'одам бўлиш'],
  },
  'comp-13': {
    slugs: ['kichkina-shahzoda'],
    hilol: [],
    intl: ['The Little Prince Antoine de Saint-Exupery'],
    uz: ['Kichkina shahzoda'],
    tokens: ['kichkina shahzoda', 'little prince'],
  },
  'comp-14': {
    slugs: ['qo-rqma'],
    hilol: [],
    intl: ['Qorqma Javlon Jovliyev'],
    uz: ['Qo‘rqma Javlon Jovliyev'],
    tokens: ['qorqma', 'қўрқма'],
  },
  'comp-15': {
    slugs: ['nur-borki-soya-bor'],
    hilol: [],
    intl: ['Nur borki soya bor'],
    uz: ['Nur borki, soya bor O‘tkir Hoshimov'],
    tokens: ['nur borki', 'нур борки'],
  },
  'comp-16': {
    slugs: ['sohil-bo-ylab-chopayotgan-olapar'],
    hilol: [],
    intl: ['Piebald Dog Running Along the Shore Chinghiz Aitmatov'],
    uz: ['Sohil bo‘ylab chopayotgan olapar'],
    tokens: ['olapar', 'piebald', 'spotted dog'],
  },
  'comp-17': {
    slugs: ['kecha-va-kunduz'],
    hilol: [],
    intl: ['Night and Day Cholpon'],
    uz: ['Kecha va kunduz Cho‘lpon'],
    tokens: ['kecha va kunduz', 'кеча ва кундуз'],
  },
  'comp-18': {
    slugs: ['kafansiz-ko-milganlar'],
    hilol: [],
    intl: ['Kafansiz komilganlar'],
    uz: ['Kafansiz ko‘milganlar Shukrullo'],
    tokens: ['kafansiz', 'кафансиз'],
  },
  'comp-19': {
    slugs: ['o-tmishdan-ertaklar'],
    hilol: [],
    intl: ['Otmishdan ertaklar'],
    uz: ['O‘tmishdan ertaklar Abdulla Qahhor'],
    tokens: ['otmishdan ertak', 'ўтмишдан эртак'],
  },
  'comp-20': {
    slugs: ['o-tkan-kunlar'],
    hilol: [],
    intl: ['Bygone Days Abdulla Qodiriy'],
    uz: ['O‘tkan kunlar Abdulla Qodiriy'],
    tokens: ['otkan kunlar', 'ўткан кунлар', 'bygone days'],
  },
  'comp-21': {
    slugs: ['yulduzli-tunlar'],
    hilol: [],
    intl: ['Starry Nights Pirimqul Qodirov'],
    uz: ['Yulduzli tunlar Pirimqul Qodirov'],
    tokens: ['yulduzli tunlar', 'юлдузли тунлар', 'starry nights'],
  },
  'comp-22': {
    slugs: ['ulug-bek-xazinasi'],
    hilol: [],
    intl: ['Ulugbek xazinasi'],
    uz: ['Ulug‘bek xazinasi Odil Yoqubov'],
    tokens: ['ulugbek xazina', 'улуғбек хазина'],
  },
  'comp-23': {
    slugs: ['tushda-kechgan-umrlar'],
    hilol: [],
    intl: ['Tushda kechgan umrlar'],
    uz: ['Tushda kechgan umrlar O‘tkir Hoshimov'],
    tokens: ['tushda kechgan', 'тушда кечган'],
  },
  'comp-24': {
    slugs: ['ijtimoiy-odoblar'],
    hilol: ['Ижтимоий одоблар'],
    intl: [],
    uz: ['Ijtimoiy odoblar'],
    tokens: ['ijtimoiy odob', 'ижтимоий одоб'],
  },
  'comp-25': {
    slugs: ['chol-va-dengiz'],
    hilol: [],
    intl: ['The Old Man and the Sea Ernest Hemingway'],
    uz: ['Chol va dengiz Ernest Xeminguey'],
    tokens: ['chol va dengiz', 'old man and the sea'],
  },
  'comp-26': {
    slugs: ['qora-quti'],
    hilol: [],
    intl: ['Psycho Robert Bloch'],
    uz: ['Qora quti Robert Blox'],
    tokens: ['qora quti', 'psycho'],
  },
  'comp-27': {
    slugs: ['otoyining-tug-ilgan-yili'],
    hilol: [],
    intl: [],
    uz: ['Otoyining tug‘ilgan yili Erkin A‘zam'],
    tokens: ['otoyi', 'отойи'],
  },
  'comp-28': {
    slugs: ['alkimyogar'],
    hilol: [],
    intl: ['The Alchemist Paulo Coelho'],
    uz: ['Alkimyogar Paulo Koelo'],
    tokens: ['alkimyogar', 'alchemist'],
  },
  'comp-29': {
    slugs: ['sir-oshiqlar-o-lmas', 'oshiqlar-o-lmas'],
    hilol: ['Ошиқлар ўлмас'],
    intl: ['Sir Asiklar Olmez Fatih Duman'],
    uz: ['Sir. Oshiqlar o‘lmas', 'Oshiqlar o‘lmas'],
    tokens: ['oshiqlar', 'asiklar', 'ошиқлар'],
    reject: ['bas qil', 'ey nafs'],
  },
  'comp-30': {
    slugs: ['iymon-shayx', 'iymon'],
    hilol: ['Иймон'],
    intl: [],
    uz: ['Iymon Shayx Muhammad Sodiq'],
    tokens: ['iymon', 'иймон'],
  },
  'comp-31': {
    slugs: ['jinoyat-va-jazo'],
    hilol: [],
    intl: ['Crime and Punishment Fyodor Dostoevsky'],
    uz: ['Jinoyat va jazo Dostoyevskiy'],
    tokens: ['jinoyat va jazo', 'crime and punishment'],
  },
  'comp-32': {
    slugs: ['dunyoning-ishlari'],
    hilol: [],
    intl: [],
    uz: ['Dunyoning ishlari O‘tkir Hoshimov'],
    tokens: ['dunyoning ishlari', 'дунёнинг ишлари'],
  },
  'comp-33': {
    slugs: ['ilm-olish-sirlari'],
    hilol: ['Илм олиш сирлари', 'Таълимул мутааллим'],
    intl: ['Instruction of the Student Al-Zarnuji'],
    uz: ['Ilm olish sirlari Imom Zarnujiy', 'Ilm olish sirlari'],
    tokens: ['ilm olish sirlari', 'илм олиш сирлари', 'zarnuj', 'зарнуж', 'instruction of the student'],
    reject: ['13 tavsiya', '13 тавсия'],
  },
  'comp-34': {
    slugs: ['duo-taqdirni-o-zgartiradi'],
    hilol: ['Дуо тақдирни ўзгартиради'],
    intl: [],
    uz: ['Duo taqdirni o‘zgartiradi'],
    tokens: ['duo taqdir', 'дуо тақдир'],
  },
  'comp-35': {
    slugs: ['samaradorlikning-21-usuli'],
    hilol: [],
    intl: ['Eat That Frog Brian Tracy'],
    uz: ['Samaradorlikning 21 usuli Brayan Treysi'],
    tokens: ['samaradorlikning 21', 'eat that frog'],
  },
  'comp-36': {
    slugs: ['jimjitlik'],
    hilol: [],
    intl: [],
    uz: ['Jimjitlik Said Ahmad'],
    tokens: ['jimjitlik', 'жимжитлик'],
  },
  'comp-37': {
    slugs: ['hadis-va-hayot-1'],
    hilol: ['Ҳадис ва Ҳаёт 1-жуз', 'Муқаддима 1-жуз', 'Ҳадис ва Ҳаёт 1'],
    intl: [],
    uz: ['Hadis va hayot 1-juz', 'Hadis va hayot 1'],
    tokens: ['1 juz', '1 жуз', 'muqaddima', 'муқаддима'],
    mustContainAny: ['hadis', 'ҳадис'],
  },
  'comp-38': {
    slugs: ['hadis-va-hayot-2'],
    hilol: ['Ҳадис ва Ҳаёт 2-жуз', 'Ислом ва Иймон 2-жуз', 'Ҳадис ва Ҳаёт 2'],
    intl: [],
    uz: ['Hadis va hayot 2-juz', 'Hadis va hayot 2'],
    tokens: ['2 juz', '2 жуз', 'islom va iymon', 'ислом ва иймон'],
    mustContainAny: ['hadis', 'ҳадис'],
  },
  'comp-39': {
    slugs: ['daftar-hoshiyasidagi-bitiklar'],
    hilol: [],
    intl: [],
    uz: ['Daftar hoshiyasidagi bitiklar'],
    tokens: ['daftar hoshiya', 'дафтар ҳошия'],
  },
  'comp-40': {
    slugs: ['sos'],
    hilol: [],
    intl: [],
    uz: ['SOS kitob', 'SOS'],
    tokens: ['sos'],
  },
  'comp-41': {
    slugs: ['noldan-milliongacha'],
    hilol: [],
    intl: [],
    uz: ['Noldan milliongacha'],
    tokens: ['noldan milliongacha', 'milliongacha'],
  },
  'comp-42': {
    slugs: ['oltin-zanglamas'],
    hilol: [],
    intl: [],
    uz: ['Oltin zanglamas Shuhrat'],
    tokens: ['oltin zanglamas', 'олтин зангламас'],
  },
  'comp-43': {
    slugs: ['qor-odam-xazinasi'],
    hilol: [],
    intl: [],
    uz: ['Qor odam xazinasi'],
    tokens: ['qor odam', 'қор одам'],
  },
  'comp-44': {
    slugs: ['haqiqiy-muhabbat'],
    hilol: ['Ҳақиқий муҳаббат'],
    intl: [],
    uz: ['Haqiqiy muhabbat kitob'],
    tokens: ['haqiqiy muhabbat', 'ҳақиқий муҳаббат'],
  },
  'comp-45': {
    slugs: ['sariq-devni-minib'],
    hilol: [],
    intl: [],
    uz: ['Sariq devni minib Xudoyberdi To‘xtaboyev', 'Sariq devni minib'],
    tokens: ['sariq devni minib', 'сариқ девни миниб'],
  },
  'comp-46': {
    slugs: ['sariq-devning-o-limi'],
    hilol: [],
    intl: [],
    uz: ['Sariq devning o‘limi Xudoyberdi To‘xtaboyev'],
    tokens: ['sariq devning', 'сариқ девнинг'],
  },
  'comp-47': {
    slugs: ['sarviqomat-dilbarim'],
    hilol: [],
    intl: ['My Poplar in a Red Neckerchief'],
    uz: ['Sarviqomat dilbarim Chingiz Aytmatov'],
    tokens: ['sarviqomat', 'сарвиқомат', 'poplar'],
  },
};

function decodeEntities(str) {
  return String(str || '')
    .replace(/&lsquo;|&rsquo;|&#39;|&apos;|&#x27;/gi, "'")
    .replace(/&quot;|&ldquo;|&rdquo;/gi, '"')
    .replace(/&amp;/gi, '&')
    .replace(/&laquo;|&raquo;/gi, '"');
}

function normalizeMatch(str) {
  return decodeEntities(str)
    .toLowerCase()
    .replace(/[‘’ʼ`´ʻ']/g, '')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function matchesHint(candidateText, hint) {
  const norm = normalizeMatch(candidateText);
  if (!norm) return false;
  if (hint.reject && hint.reject.some((r) => norm.includes(normalizeMatch(r)))) {
    return false;
  }
  if (hint.mustContainAny && !hint.mustContainAny.some((m) => norm.includes(normalizeMatch(m)))) {
    return false;
  }
  return hint.tokens.some((tok) => norm.includes(normalizeMatch(tok)));
}

/**
 * Downloads raw image bytes and normalizes them into a clean portrait JPEG:
 * - Rejects tiny thumbnails (< 200x240)
 * - Auto-trims white e-commerce padding on 1:1 square canvases using sharp
 * - Outputs crisp max-480px wide progressive JPEG (> 3KB, valid FF D8 FF magic bytes)
 */
async function fetchAndNormalizeCover(url) {
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': UA_BROWSER, Accept: 'image/*,*/*;q=0.8' },
      redirect: 'follow',
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) return null;
    const rawBuf = Buffer.from(await res.arrayBuffer());
    if (rawBuf.length <= MIN_BYTES) return null;

    const meta = await sharp(rawBuf).metadata();
    if (!meta.width || !meta.height) return null;
    if (meta.width < 180 || meta.height < 220) return null;

    let pipeline = sharp(rawBuf).flatten({ background: '#ffffff' });
    const aspect = meta.width / meta.height;

    if (aspect > 0.82) {
      // Square or padded e-commerce image -> attempt white outer border trim
      try {
        const trimmedBuf = await sharp(rawBuf)
          .flatten({ background: '#ffffff' })
          .trim({ background: '#ffffff', threshold: 22 })
          .toBuffer();
        const tMeta = await sharp(trimmedBuf).metadata();
        const tAspect = tMeta.width && tMeta.height ? tMeta.width / tMeta.height : 1;

        if (
          tMeta.width &&
          tMeta.height &&
          tMeta.width >= 180 &&
          tMeta.height >= 240 &&
          tAspect >= 0.5 &&
          tAspect <= 0.84
        ) {
          pipeline = sharp(trimmedBuf);
        } else {
          // Safe centered 2:3 book crop for square store images with light shadows/white covers
          const cropW = Math.round(meta.width * 0.67);
          const cropH = Math.round(meta.height * 0.96);
          const left = Math.max(0, Math.round((meta.width - cropW) / 2));
          const top = Math.max(0, Math.round((meta.height - cropH) / 2));
          pipeline = sharp(rawBuf)
            .flatten({ background: '#ffffff' })
            .extract({ left, top, width: cropW, height: cropH });
        }
      } catch {
        const cropW = Math.round(meta.width * 0.67);
        const cropH = Math.round(meta.height * 0.96);
        const left = Math.max(0, Math.round((meta.width - cropW) / 2));
        const top = Math.max(0, Math.round((meta.height - cropH) / 2));
        pipeline = sharp(rawBuf)
          .flatten({ background: '#ffffff' })
          .extract({ left, top, width: cropW, height: cropH });
      }
    }

    const outBuf = await pipeline
      .resize({ width: 480, withoutEnlargement: true })
      .jpeg({ quality: 88, progressive: true })
      .toBuffer();

    const finalMeta = await sharp(outBuf).metadata();
    if (
      outBuf.length <= MIN_BYTES ||
      outBuf[0] !== 0xff ||
      outBuf[1] !== 0xd8 ||
      outBuf[2] !== 0xff ||
      !finalMeta.width ||
      !finalMeta.height ||
      finalMeta.height <= finalMeta.width
    ) {
      return null;
    }

    return { buf: outBuf, width: finalMeta.width, height: finalMeta.height };
  } catch {
    return null;
  }
}

async function loadMutolaaBookUrls() {
  try {
    const res = await fetch('https://mutolaa.com/sitemap.xml', {
      headers: { 'User-Agent': UA_BROWSER },
      signal: AbortSignal.timeout(12000),
    });
    if (!res.ok) return [];
    const xml = await res.text();
    const matches = xml.match(/https:\/\/mutolaa\.com\/uz\/book\/[a-z0-9-]+/gi) || [];
    return [...new Set(matches)];
  } catch {
    return [];
  }
}

async function searchMutolaa(bookUrls, hint) {
  if (!bookUrls.length || !hint.slugs?.length) return null;

  const candidates = [];
  for (const slugPattern of hint.slugs) {
    // Exact slug match first, then startsWith/includes
    const exact = bookUrls.filter((u) => u.endsWith(`/book/${slugPattern}`));
    const partial = bookUrls.filter(
      (u) => !exact.includes(u) && u.includes(`/book/${slugPattern}`)
    );
    candidates.push(...exact, ...partial.slice(0, 2));
  }

  const uniqueCandidates = [...new Set(candidates)].slice(0, 3);
  for (const pageUrl of uniqueCandidates) {
    try {
      const res = await fetch(pageUrl, {
        headers: { 'User-Agent': UA_BROWSER },
        signal: AbortSignal.timeout(9000),
      });
      if (!res.ok) continue;
      const html = await res.text();
      const titleTag = (html.match(/<title>([^<]+)<\/title>/i) || [])[1] || '';
      if (!matchesHint(`${titleTag} ${pageUrl}`, hint)) continue;

      const minioImgs =
        html.match(/https?:\/\/cdn-minio\.mutolaa\.com\/media\/books\/[^"'\s<>\\]+\.(?:jpg|jpeg|png|webp)/gi) ||
        [];
      if (!minioImgs.length) continue;

      const img = await fetchAndNormalizeCover(minioImgs[0]);
      if (img) return { ...img, source: 'mutolaa.com', url: minioImgs[0] };
    } catch {
      // continue
    }
  }
  return null;
}

async function searchHilolNashr(hint) {
  if (!hint.hilol?.length) return null;
  for (const q of hint.hilol) {
    try {
      const res = await fetch(
        `https://hilolnashr.uz/index.php?route=product/search&search=${encodeURIComponent(q)}`,
        {
          headers: { 'User-Agent': UA_BROWSER },
          signal: AbortSignal.timeout(9000),
        }
      );
      if (!res.ok) continue;
      const html = await res.text();
      const content = html.split('id="content"')[1] || '';
      const imgTags = content.match(/<img[^>]*hilolnashr\.uz\/image\/cache\/catalog\/[^>]*>/gi) || [];
      for (const tag of imgTags) {
        const alt = (tag.match(/\balt="([^"]+)"/i) || [])[1] || '';
        const src = (tag.match(/\bsrc="([^"]+)"/i) || [])[1] || '';
        const srcset = (tag.match(/\bsrcset="([^"]+)"/i) || [])[1] || '';
        if (!src || src.includes('70x70') || src.includes('logo') || src.includes('icon')) continue;
        if (!matchesHint(alt, hint)) continue;

        const hiResMatch = srcset.match(/(https?:\/\/[^\s,]+)\s+2x/i);
        const preferredUrl = hiResMatch ? hiResMatch[1] : src;
        const img =
          (await fetchAndNormalizeCover(preferredUrl)) || (await fetchAndNormalizeCover(src));
        if (img) return { ...img, source: 'hilolnashr.uz', url: preferredUrl };
      }
    } catch {
      // continue
    }
  }
  return null;
}

async function searchOpenLibrary(hint) {
  if (!hint.intl?.length) return null;
  for (const q of hint.intl) {
    try {
      const res = await fetch(
        `https://openlibrary.org/search.json?q=${encodeURIComponent(q)}&limit=6&fields=title,author_name,cover_i`,
        {
          headers: { 'User-Agent': 'ShaxsiyKutubxona/2.0' },
          signal: AbortSignal.timeout(9000),
        }
      );
      if (!res.ok) continue;
      const data = await res.json();
      for (const doc of data.docs || []) {
        if (!doc.cover_i) continue;
        const label = `${doc.title || ''} ${(doc.author_name || []).join(' ')}`;
        if (!matchesHint(label, hint)) continue;
        const url = `https://covers.openlibrary.org/b/id/${doc.cover_i}-L.jpg`;
        const img = await fetchAndNormalizeCover(url);
        if (img) return { ...img, source: 'openlibrary.org', url };
      }
    } catch {
      // continue
    }
  }
  return null;
}

async function searchItunesBooks(hint) {
  if (!hint.intl?.length) return null;
  for (const q of hint.intl) {
    try {
      const res = await fetch(
        `https://itunes.apple.com/search?term=${encodeURIComponent(q)}&media=ebook&limit=5`,
        {
          headers: { 'User-Agent': UA_BROWSER },
          signal: AbortSignal.timeout(9000),
        }
      );
      if (!res.ok) continue;
      const data = await res.json();
      for (const item of data.results || []) {
        if (!item.artworkUrl100) continue;
        const label = `${item.trackName || ''} ${item.artistName || ''}`;
        if (!matchesHint(label, hint)) continue;
        const url = item.artworkUrl100.replace('100x100bb', '600x600bb');
        const img = await fetchAndNormalizeCover(url);
        if (img) return { ...img, source: 'itunes.apple.com', url };
      }
    } catch {
      // continue
    }
  }
  return null;
}

async function searchAsaxiy(hint) {
  if (!hint.uz?.length) return null;
  for (const q of hint.uz) {
    try {
      const res = await fetch(`https://asaxiy.uz/product?key=${encodeURIComponent(q)}`, {
        headers: { 'User-Agent': UA_BROWSER },
        signal: AbortSignal.timeout(9000),
      });
      if (!res.ok) continue;
      const html = await res.text();
      const imgTags = html.match(/<img[^>]*itemprop="image"[^>]*>/gi) || [];
      for (const tag of imgTags) {
        const title = (tag.match(/\btitle="([^"]+)"/i) || [])[1] || '';
        const alt = (tag.match(/\balt="([^"]+)"/i) || [])[1] || '';
        const src = (tag.match(/\bsrc="([^"]+)"/i) || [])[1] || '';
        const fallback = (tag.match(/\bdata-fallback="([^"]+)"/i) || [])[1] || '';
        if (!src || src.includes('no-image')) continue;
        if (title && !title.includes('rasm №1') && !title.includes('rasm #1')) continue;
        const label = `${title} ${alt}`;
        if (!matchesHint(label, hint)) continue;

        const img =
          (await fetchAndNormalizeCover(src)) ||
          (fallback ? await fetchAndNormalizeCover(fallback) : null);
        if (img) return { ...img, source: 'asaxiy.uz(trim)', url: src };
      }
    } catch {
      // continue
    }
  }
  return null;
}

async function processBook(book, mutolaaUrls) {
  const outFile = path.join(COVERS_DIR, `${book.id}.jpg`);

  // Skip already valid portrait .jpg cover on re-runs
  try {
    const existing = await fs.readFile(outFile);
    if (existing.length > MIN_BYTES && existing[0] === 0xff && existing[1] === 0xd8) {
      const m = await sharp(existing).metadata();
      if (m.width && m.height && m.height > m.width) {
        return {
          id: book.id,
          title: book.title,
          coverPath: `/covers/${book.id}.jpg`,
          bytes: existing.length,
          dims: `${m.width}x${m.height}`,
          source: 'cached',
        };
      }
    }
  } catch {
    // not cached yet
  }

  // 0. Manual verified direct cover URL override
  if (MANUAL_COVER_URLS[book.id]) {
    const img = await fetchAndNormalizeCover(MANUAL_COVER_URLS[book.id]);
    if (img) {
      await fs.writeFile(outFile, img.buf);
      return {
        id: book.id,
        title: book.title,
        coverPath: `/covers/${book.id}.jpg`,
        bytes: img.buf.length,
        dims: `${img.width}x${img.height}`,
        source: 'manual-verified',
      };
    }
  }

  const hint = BOOK_HINTS[book.id] || {
    slugs: [],
    hilol: [],
    intl: [`${book.title} ${book.author}`],
    uz: [book.title],
    tokens: [book.title.split(' ')[0]],
  };

  // Native 2:3 digital book covers FIRST -> trimmed publisher/bookstore fallback
  const result =
    (await searchMutolaa(mutolaaUrls, hint)) ||
    (await searchHilolNashr(hint)) ||
    (await searchOpenLibrary(hint)) ||
    (await searchItunesBooks(hint)) ||
    (await searchAsaxiy(hint));

  if (!result) {
    return {
      id: book.id,
      title: book.title,
      coverPath: '',
      bytes: 0,
      dims: '0x0',
      source: 'MISSING',
    };
  }

  await fs.writeFile(outFile, result.buf);
  return {
    id: book.id,
    title: book.title,
    coverPath: `/covers/${book.id}.jpg`,
    bytes: result.buf.length,
    dims: `${result.width}x${result.height}`,
    source: result.source,
  };
}

function parseBooksFromSeed(seedSource) {
  const books = [];
  const regex =
    /id:\s*'([^']+)',[\s\S]*?title:\s*(?:'([^']+)'|"([^"]+)"),[\s\S]*?author:\s*(?:'([^']+)'|"([^"]+)")/g;
  let match;
  while ((match = regex.exec(seedSource)) !== null) {
    books.push({
      id: match[1],
      title: match[2] || match[3],
      author: match[4] || match[5],
    });
  }
  return books;
}

function updateSeedFileCoverUrls(seedSource, coverMap) {
  let updated = seedSource;
  for (const [id, coverPath] of Object.entries(coverMap)) {
    const escapedId = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const blockRegex = new RegExp(`(id:\\s*'${escapedId}'[\\s\\S]*?coverUrl:\\s*)'[^']*'`, 'm');
    updated = updated.replace(blockRegex, `$1'${coverPath}'`);
  }
  return updated;
}

async function runPool(items, concurrency, worker) {
  const results = new Array(items.length);
  let nextIdx = 0;
  async function runner() {
    while (nextIdx < items.length) {
      const idx = nextIdx;
      nextIdx += 1;
      results[idx] = await worker(items[idx]);
      const r = results[idx];
      const kb = r.bytes > 0 ? `${(r.bytes / 1024).toFixed(1)}KB` : '0KB';
      console.log(
        `[${String(idx + 1).padStart(2, '0')}/${items.length}] ${r.id.padEnd(7)} | ${r.source.padEnd(16)} | ${r.dims.padEnd(9)} | ${kb.padStart(6)} | ${r.title}`
      );
    }
  }
  await Promise.all(Array.from({ length: concurrency }, () => runner()));
  return results;
}

async function main() {
  await fs.mkdir(COVERS_DIR, { recursive: true });
  const seedSource = await fs.readFile(SEED_FILE, 'utf8');
  const books = parseBooksFromSeed(seedSource);

  console.log('Loading Mutolaa.com official digital catalog sitemap...');
  const mutolaaUrls = await loadMutolaaBookUrls();
  console.log(`Indexed ${mutolaaUrls.length} Mutolaa book pages. Fetching ${books.length} portrait 2:3 covers...\n`);

  const results = await runPool(books, 5, (book) => processBook(book, mutolaaUrls));

  const coverMap = {};
  let foundCount = 0;
  const missing = [];

  for (const r of results) {
    coverMap[r.id] = r.coverPath;
    if (r.coverPath) foundCount += 1;
    else missing.push(r);
  }

  const nextSeed = updateSeedFileCoverUrls(seedSource, coverMap);
  await fs.writeFile(SEED_FILE, nextSeed, 'utf8');

  console.log('\n========================================');
  console.log(`VERIFIED PORTRAIT COVERS SAVED: ${foundCount} / ${books.length}`);
  if (missing.length > 0) {
    console.log(`MISSING (${missing.length}):`);
    for (const m of missing) {
      console.log(`  - ${m.id}: ${m.title}`);
    }
  }
  console.log('Updated src/data/seedBooks.ts with local /covers/<id>.jpg paths.');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
