# Késésfigyelő-riasztások n8n-hez

[English version](README.md)

[n8n](https://n8n.io)-workflow, amely figyeli a kiválasztott budapesti vonalakat, és push-értesítést küld, ha késnek. A vonalakat érintő BKK-közleményeket is továbbítja. Az adatok a [Késésfigyelő](https://kesesfigyelo.armands.dev) nyilvános API-jából jönnek, amely percről percre rögzíti minden vonal késését. Az értesítések az [ntfy](https://ntfy.sh)-ra mennek: telefonos appba, böngészőfülre vagy saját szerverre.

![A workflow az n8n szerkesztőjében](docs/workflow.png)

## Mit küld

| Mikor | Értesítés |
|---|---|
| Egy figyelt vonal késésének mediánja az utolsó 5 percben eléri a küszöböt (alapból 180 mp) | `4: kb. 4 perc késés` |
| A vonal a küszöb kétharmada alá kerül | `4: helyreállt` |
| Új BKK-közlemény érint egy figyelt vonalat | `BKK-közlemény: 4, 6`, alatta a közlemény szövege |

Minden eseményről egyszer szól. Ha egy vonal tartósan késik, nem ismétli a riasztást, a „késik” és a „helyreállt” szint közötti rés pedig megakadályozza az ide-oda billegést. A szövegek alapból magyarok, `"lang": "en"` beállítással angolok.

![Értesítések az ntfy webappban](docs/ntfy.png)

*Demó-képernyőkép, a küszöb 1 másodpercre csökkentve.*

## Beállítás

1. **Importálás:** az n8n-ben a Workflows > Import from File menüben válaszd ki a [`workflow/kesesfigyelo-alerts.json`](workflow/kesesfigyelo-alerts.json) fájlt. Az n8n 3.5.5-ös verziójával teszteltem.
2. **Konfigurálás:** nyisd meg a **Config** node-ot, és szerkeszd a JSON-t:

   ```json
   {
     "apiBase": "https://kesesfigyelo.armands.dev",
     "routes": ["4", "6", "M3"],
     "thresholdSec": 180,
     "windowMinutes": 5,
     "lang": "hu",
     "ntfyUrl": "https://ntfy.sh",
     "ntfyTopic": "CHANGE-ME-to-a-long-random-topic"
   }
   ```

   - **`routes`:** a vonalak rövid neve, ahogy a járműveken szerepel (`4`, `M3`, `100E`). Ha egy pótlójárat ugyanazt a nevet viseli, mindkettőt figyeli, és a nagyobb késés számít.
   - **`ntfyTopic`:** a nyilvános ntfy.sh szerveren bárki olvashatja a topicot, aki ismeri a nevét, ezért legyen hosszú és véletlenszerű. Az ntfy appban iratkozz fel rá.
3. **Kipróbálás:** kattints a **Run now** gombra. Alacsony küszöbbel néhány másodpercen belül megjön az értesítés.
4. **Publikálás:** publikáld a workflow-t. Ezután 5 percenként fut.

**Helyi kipróbálás saját ntfy-jal:** a `docker compose up -d` elindítja az n8n-t a http://127.0.0.1:5678, az ntfy-t a http://127.0.0.1:8090 címen. A Config node-ban ilyenkor `"ntfyUrl": "http://ntfy"` legyen. Az első megnyitáskor az n8n tulajdonosi fiók létrehozását kéri. Utána a workflow importálható a szerkesztőben (⋯ → Import from File → `workflow/kesesfigyelo-alerts.json`) vagy parancssorból: `docker compose exec n8n n8n import:workflow --input=/workflow/kesesfigyelo-alerts.json`.

## Működés

`Ütemező (5 perc) → Config → Routes → Alerts → Watched lines → Line (vonalanként egy hívás) → Evaluate → Notify`

- **API-hívások:** a HTTP node-ok a `/api/routes` (rövid név → route id), a `/api/alerts` (aktuális BKK-közlemények) és a `/api/line/<route id>` (percenkénti mediánkésés) végpontot hívják. Az API ezeket legfeljebb 5 percig gyorsítótárazza, így gyakoribb lekérdezés nem hoz új adatot.
- **Evaluate:** ez a Code node tartalmazza a döntési logikát ([`src/evaluate.js`](src/evaluate.js), a build ágyazza be). A legfrissebb 5 adatot tartalmazó perc mediánjával számol. Kihagyja azt a vonalat, amelynek a legfrissebb perce 10 percnél régebbi, és megtartja a korábbi állapotát, így az adat kimaradása nem számít helyreállásnak.
- **Állapot:** hogy mely vonalak késnek, és mely közleményekről ment már értesítés, azt a workflow static datája tárolja. Az n8n a static datát csak a publikált, triggerrel indított futásoknál menti el, a kézi tesztfutásoknál nem.
- **Első futás:** az első futás csak felírja a már kint lévő közleményeket, így a publikálás után nem érkezik meg egyszerre az egész napi közleménylista.

## Fejlesztés

```
src/evaluate.js          döntési logika (tiszta függvény)
scripts/build.mjs        ebből építi a workflow/kesesfigyelo-alerts.json-t
scripts/e2e.sh           end-to-end teszt Dockerben
tests/evaluate.test.mjs  egységtesztek
```

```
node --test tests/evaluate.test.mjs
node scripts/build.mjs        # az src/ vagy a workflow felépítésének változása után
./scripts/e2e.sh              # kb. 5 perc; Docker és hálózat kell hozzá
```

- **End-to-end teszt:** 1 perces ütemezéssel, 1 másodperces küszöbbel és az éppen késő vonalakkal építi meg a workflow-t, majd külön Compose-projektben elindítja az n8n-t és az ntfy-t. Publikálja a workflow-t, kivár négy ütemezett futást, és ellenőrzi, hogy minden értesítés pontosan egyszer érkezett meg. Ez azt is igazolja, hogy az állapot megmarad a futások között.
- **CI:** lefuttatja az egységteszteket, és ellenőrzi, hogy a commitolt workflow-fájl egyezik-e a builddel.

## Licenc

MIT, lásd: [LICENSE](LICENSE).
