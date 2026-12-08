// Descriptions shown in the app, one string per language. en and zh stay in
// oih.plugin.json; this fills every other language the app supports.

const L = [
  'ar', 'bg', 'bn', 'ca', 'cs', 'da', 'de', 'el', 'es', 'fi', 'fil', 'fr',
  'he', 'hi', 'hr', 'hu', 'id', 'it', 'ja', 'ko', 'ms', 'nb', 'nl', 'pl',
  'pt', 'ro', 'ru', 'sk', 'sv', 'th', 'tr', 'uk', 'vi', 'zh-Hant',
];

function row(text) {
  const parts = text.split('|');
  if (parts.length !== L.length) {
    throw new Error(`${parts.length} languages, want ${L.length}: ${text.slice(0, 40)}`);
  }
  return Object.fromEntries(L.map((code, index) => [code, parts[index]]));
}

import { MORE } from './description_rest.mjs';

export const DESCRIPTIONS = {
  ...MORE,
  'cloud.iothub.tools.endpoint-inspector': row(
    'يعرض ما يسلّمه التطبيق ويعمل مع المنفذ عبر HTTP أو TCP أو UDP.|Показва какво подава приложението и говори с порта по HTTP, TCP или UDP.|অ্যাপ যা দেয় তা দেখায় এবং HTTP, TCP বা UDP-তে পোর্টের সঙ্গে কথা বলে।|Mostra què lliura l\'aplicació i parla amb el port per HTTP, TCP o UDP.|Ukáže, co aplikace předá, a mluví s portem přes HTTP, TCP nebo UDP.|Viser, hvad appen giver, og taler med porten over HTTP, TCP eller UDP.|Zeigt, was die App übergibt, und spricht den Port über HTTP, TCP oder UDP an.|Δείχνει τι δίνει η εφαρμογή και μιλά στη θύρα μέσω HTTP, TCP ή UDP.|Muestra lo que entrega la aplicación y habla con el puerto por HTTP, TCP o UDP.|Näyttää, mitä sovellus antaa, ja puhuu portille HTTP:llä, TCP:llä tai UDP:llä.|Ipinapakita ang ibinibigay ng app at nakikipag-usap sa port sa HTTP, TCP o UDP.|Montre ce que l\'application fournit et parle au port en HTTP, TCP ou UDP.|מציג מה האפליקציה מוסרת ומדבר עם היציאה ב-HTTP, ב-TCP או ב-UDP.|ऐप जो देता है उसे दिखाता है और HTTP, TCP या UDP पर पोर्ट से बात करता है।|Pokazuje što aplikacija predaje i razgovara s portom preko HTTP, TCP ili UDP.|Megmutatja, mit ad át az alkalmazás, és HTTP, TCP vagy UDP kapcsolaton beszél a porttal.|Menampilkan apa yang diberikan aplikasi dan berbicara dengan port lewat HTTP, TCP, atau UDP.|Mostra ciò che l\'app consegna e parla con la porta via HTTP, TCP o UDP.|アプリが渡す内容を表示し、HTTP、TCP、UDP でポートと通信します。|앱이 넘기는 내용을 보여주고 HTTP, TCP, UDP로 포트와 통신합니다.|Menunjukkan apa yang diberikan apl dan bercakap dengan port melalui HTTP, TCP atau UDP.|Viser hva appen gir, og snakker med porten over HTTP, TCP eller UDP.|Toont wat de app meegeeft en praat met de poort via HTTP, TCP of UDP.|Pokazuje, co przekazuje aplikacja, i rozmawia z portem przez HTTP, TCP lub UDP.|Mostra o que o aplicativo entrega e fala com a porta por HTTP, TCP ou UDP.|Arată ce predă aplicația și vorbește cu portul prin HTTP, TCP sau UDP.|Показывает, что передаёт приложение, и говорит с портом по HTTP, TCP или UDP.|Ukáže, čo aplikácia odovzdá, a hovorí s portom cez HTTP, TCP alebo UDP.|Visar vad appen lämnar och pratar med porten över HTTP, TCP eller UDP.|แสดงสิ่งที่แอปส่งให้ และคุยกับพอร์ตผ่าน HTTP, TCP หรือ UDP|Uygulamanın verdiğini gösterir ve bağlantı noktasıyla HTTP, TCP veya UDP üzerinden konuşur.|Показує, що передає застосунок, і говорить із портом через HTTP, TCP або UDP.|Cho xem ứng dụng giao gì và nói với cổng qua HTTP, TCP hoặc UDP.|顯示應用交給小程式的初始化參數，並透過 HTTP、TCP 或 UDP 與連接埠通訊。',
  ),
};
