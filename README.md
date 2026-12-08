# Deno + Prisma ORM + Hegel

Deno 2 -palvelin, jossa PostgreSQL ja Prisma ORM 8 säilyttävät käyttäjätilit ja
tehtävät. API sisältää rekisteröitymisen, kirjautumisen, käyttäjähallinnan sekä
roolit `viewer`, `editor` ja `admin`. Hegelin ominaisuuspohjaiset testit
tarkistavat sivutusta, syötteitä ja käyttöoikeuksia.

## Käynnistä

Tarvitset Deno 2:n sekä Docker Composen tai oman PostgreSQL-kannan.

```sh
cp .env.example .env
deno install --frozen
openssl rand -hex 32
```

Kopioi viimeisen komennon tulos `.env`-tiedoston `JWT_SECRET`-arvoksi. Palvelin
vaatii vähintään 32 UTF-8-tavun allekirjoitusavaimen. Täytä myös `ADMIN_EMAIL`
ja itse valitsemasi `ADMIN_PASSWORD` (12–128 merkkiä); `ADMIN_NAME` on
valinnainen, enintään 80 merkkiä. Nämä `ADMIN_*`-arvot tarvitaan vain
ylläpitäjän luontiin.

Alusta **uusi kanta**, luo ylläpitäjä ja käynnistä palvelin:

```sh
docker compose up -d db
deno task db:init
deno task db:verify
deno task admin:create
deno task start
```

`admin:create` luo uuden aktiivisen ylläpitäjän annetuilla tunnuksilla. Se ei
korvaa olemassa olevan tilin salasanaa tai roolia. Jo käytössä oleva sähköposti
estää luonnin. Oletustunnuksia ei ole, eikä käynnistys tai käyttäjälistan haku
lisää demokäyttäjiä. Kehitystilassa `deno task dev` käynnistää palvelimen
muutoksia seuraavassa tilassa.

Palvelin kuuntelee oletuksena portissa **8000**. `.env`-tiedoston `PORT` vaihtaa
portin. `PGHOST`, `PGUSER`, `PGPASSWORD` ja `PGDATABASE` ovat pakollisia;
`PGPORT` on oletuksena 5432. Sovellus ja Prisma CLI käyttävät samaa
PostgreSQL-konfiguraatiota. Tunnusten, salasanan ja tietokannan nimen
URL-erikoismerkit enkoodataan automaattisesti.

Kun kanta ja ylläpitäjä ovat valmiina, myös sovelluksen voi käynnistää kontissa:

```sh
docker compose up --build deno
```

Compose käyttää samoja `.env`-muuttujia ja `JWT_SECRET`-avainta, mutta asettaa
sovelluskontin tietokannan osoitteeksi `db:5432`. Adminer käynnistyy erikseen
komennolla `docker compose up -d adminer` osoitteeseen <http://localhost:8080>.

## Tunnistautuminen ja roolit

Rekisteröityminen luo aina aktiivisen `viewer`-tilin. Käyttäjä ei voi valita
rekisteröitymisessä rooliaan. Sähköposti normalisoidaan pieniksi kirjaimiksi
ilman ympäröiviä välilyöntejä; tietokannan uniikki indeksi estää myös saman
osoitteen eri kirjainkoossa.

Kirjautuminen ja rekisteröityminen palauttavat:

```json
{
  "token": "JWT-tunniste",
  "tokenType": "Bearer",
  "expiresIn": 7200,
  "user": {
    "id": "käyttäjän UUID",
    "email": "kayttaja@example.test",
    "username": null,
    "name": null,
    "role": "viewer",
    "active": true,
    "createdAt": "2026-01-01T00:00:00.000Z",
    "updatedAt": "2026-01-01T00:00:00.000Z"
  }
}
```

Lähetä tunniste suojatuilla reiteillä otsakkeessa `Authorization: Bearer TOKEN`.
HS256-allekirjoitetun JWT:n voimassaoloaika on kaksi tuntia. API ei käytä
tunnistautumisevästeitä. Salasanoista tallennetaan suolattu
PBKDF2-HMAC-SHA-256-tiiviste, jossa on 600 000 kierrosta. Salasana,
`passwordHash` ja `tokenVersion` eivät sisälly käyttäjävastauksiin.

Rooli ja tilin aktiivisuus tarkistetaan PostgreSQL:stä jokaisella suojatulla
pyynnöllä. Pelkkä roolimuutos vaikuttaa saman tunnisteen oikeuksiin seuraavasta
pyynnöstä alkaen. Uloskirjautuminen, salasanan vaihto tai ylläpitäjän tekemä
salasanan asetus sekä aktiivisuustilan muutos kasvattavat `tokenVersion`-arvoa
ja mitätöivät **kaikki kyseisen tilin aiemmat tunnisteet**. Tilin avaaminen ei
palauta vanhoja istuntoja. Kirjaudu uudelleen saadaksesi uuden tunnisteen.

| Toiminto                                               | `viewer` | `editor` | `admin` |
| ------------------------------------------------------ | -------- | -------- | ------- |
| Oman profiilin luku ja muokkaus, oma salasanan vaihto  | Kyllä    | Kyllä    | Kyllä   |
| Tehtävien luku                                         | Kyllä    | Kyllä    | Kyllä   |
| Tehtävien luonti, muokkaus ja poisto                   | Ei       | Kyllä    | Kyllä   |
| Käyttäjien listaus, luonti, muokkaus, roolit ja poisto | Ei       | Ei       | Kyllä   |

Tehtävät kuuluvat yhteen yhteiseen tiimiin. Muokkaaja ja ylläpitäjä voivat
muuttaa kaikkia tehtäviä; tämä esimerkki ei eristä organisaatioita tai omia
tehtävälistoja. Palvelin asettaa tehtävän `createdBy`-arvoksi kirjautuneen
käyttäjän UUID:n.

## HTTP-rajapinta

JSON-runkoiset pyynnöt tarvitsevat `Content-Type: application/json`-otsakkeen.
Taulukon kentät ovat sallittujen kenttien lista; tuntemattomat kentät hylätään.
`id` tarkoittaa UUID-tunnistetta.

| Metodi ja reitti         | Oikeus            | Runko tai toiminto                                                                       |
| ------------------------ | ----------------- | ---------------------------------------------------------------------------------------- |
| `GET /api/health`        | Julkinen          | `{ "ok": true }`                                                                         |
| `POST /api/register`     | Julkinen          | Pakolliset `email`, `password`; valinnaiset `name`, `username`                           |
| `POST /api/login`        | Julkinen          | `email`, `password`                                                                      |
| `POST /api/logout`       | Kirjautunut       | Mitätöi tilin kaikki tunnisteet; ei runkoa                                               |
| `GET /api/me`            | Kirjautunut       | Oma käyttäjä                                                                             |
| `PATCH /api/me`          | Kirjautunut       | `name`, `username`                                                                       |
| `PATCH /api/me/password` | Kirjautunut       | `currentPassword`, `password`                                                            |
| `GET /api/users`         | `admin`           | Sivutettu käyttäjälista                                                                  |
| `POST /api/users`        | `admin`           | Pakolliset `email`, `password`; valinnaiset `name`, `username`, `role` (oletus `viewer`) |
| `GET /api/users/:id`     | `admin`           | Yksittäinen käyttäjä                                                                     |
| `PATCH /api/users/:id`   | `admin`           | `email`, `name`, `username`, `role`, `active`, `password`                                |
| `DELETE /api/users/:id`  | `admin`           | Käyttäjän poisto                                                                         |
| `GET /api/tasks`         | Kirjautunut       | Sivutettu tehtävälista                                                                   |
| `POST /api/tasks`        | `editor`, `admin` | Pakollinen `title`; valinnainen `content`                                                |
| `GET /api/tasks/:id`     | Kirjautunut       | Yksittäinen tehtävä                                                                      |
| `PATCH /api/tasks/:id`   | `editor`, `admin` | `title`, `content`                                                                       |
| `DELETE /api/tasks/:id`  | `editor`, `admin` | Tehtävän poisto                                                                          |

`GET /` on ylläpitäjälle suojattu käyttäjälistan alias. Käyttäjän luku, muokkaus
ja ylläpitäjän tekemä luonti palauttavat `{ "user": ... }`; tehtävien vastaava
rakenne on `{ "task": ... }`. Luonti ja rekisteröityminen palauttavat 201:n,
muut onnistuneet JSON-vastaukset 200:n. Poisto, uloskirjautuminen ja oman
salasanan vaihto palauttavat 204:n ilman runkoa.

Päivityksessä on annettava vähintään yksi kenttä. `name`, `username` ja
`content` voi tyhjentää arvolla `null`. Nimen enimmäispituus on 80,
käyttäjänimen 50, sähköpostin 254, tehtävän otsikon 200 ja sisällön 8 000
merkkiä. Otsikko ei saa olla tyhjä. Uuden salasanan pituus on 12–128 merkkiä,
`active` on JSON-totuusarvo ja `role` jokin kolmesta määritellystä roolista.

Viimeistä aktiivista, kirjautumiskykyistä ylläpitäjää ei voi alentaa, sulkea tai
poistaa. Aktiivisella ylläpitäjällä on oltava salasana; vanhan tilin roolin ja
salasanan voi asettaa samalla ylläpitäjän päivityspyynnöllä. Oma tunnus ei ole
poistettavissa API:n kautta. Käyttäjän poisto estyy myös, jos hänellä on
tehtäviä: poista tehtävät ensin tai sulje tili muuttamalla `active` arvoon
`false`. Nämä ristiriidat palauttavat 409:n. Tietokannan transaktiot suojaavat
viimeisen ylläpitäjän tarkistusta ja tunnisteiden mitätöintiä rinnakkaisilta
muutoksilta; tehtävien viiteavain estää orvot tekijät. Sovellus asettaa
tietokantayhteyksille `READ COMMITTED` -eristystason, jotta lukkoa odottanut
tilimuutos näkee edellisen muutoksen ennen ylläpitäjämäärän tarkistusta.

### Curl-esimerkit

Seuraavat Bash-esimerkit käyttävät `curl`- ja `jq`-komentoja. Anna
`admin:create`-vaiheessa luomasi ylläpitäjätunnukset:

```bash
BASE_URL=http://localhost:8000
read -r -p 'Ylläpitäjän sähköposti: ' API_EMAIL
read -r -s -p 'Salasana: ' API_PASSWORD
printf '\n'
ADMIN_TOKEN=$(
  jq -n --arg email "$API_EMAIL" --arg password "$API_PASSWORD" \
    '{email: $email, password: $password}' |
  curl -fsS "$BASE_URL/api/login" \
    -H 'Content-Type: application/json' --data-binary @- |
  jq -er '.token'
)
unset API_PASSWORD

curl -fsS "$BASE_URL/api/me" -H "Authorization: Bearer $ADMIN_TOKEN"
curl -fsS "$BASE_URL/api/users?limit=2&offset=0" \
  -H "Authorization: Bearer $ADMIN_TOKEN"
```

Luo muokkaaja. Korvaa esimerkkisalasana omalla 12–128 merkin salasanalla:

```bash
USER_ID=$(
  curl -fsS "$BASE_URL/api/users" \
    -H "Authorization: Bearer $ADMIN_TOKEN" \
    -H 'Content-Type: application/json' \
    --data '{"email":"editor@example.test","password":"OmaPitkaSalasana2026!","name":"Elli","role":"editor"}' |
  jq -er '.user.id'
)
curl -fsS -X PATCH "$BASE_URL/api/users/$USER_ID" \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H 'Content-Type: application/json' --data '{"role":"viewer"}'
```

Ylläpitäjä voi myös luoda ja muuttaa yhteisen tiimin tehtäviä:

```bash
TASK_ID=$(
  curl -fsS "$BASE_URL/api/tasks" \
    -H "Authorization: Bearer $ADMIN_TOKEN" \
    -H 'Content-Type: application/json' \
    --data '{"title":"Testaa käyttöoikeudet","content":"Kokeile myös viewer-roolia."}' |
  jq -er '.task.id'
)
curl -fsS -X PATCH "$BASE_URL/api/tasks/$TASK_ID" \
  -H "Authorization: Bearer $ADMIN_TOKEN" \
  -H 'Content-Type: application/json' --data '{"title":"Käyttöoikeudet testattu"}'
curl -fsS "$BASE_URL/api/tasks?limit=10&offset=0" \
  -H "Authorization: Bearer $ADMIN_TOKEN"
curl -i -X POST "$BASE_URL/api/logout" -H "Authorization: Bearer $ADMIN_TOKEN"
```

### Sivutus

Käyttäjä- ja tehtävälistat hyväksyvät samat sivutusparametrit:

| Parametri | Oletus | Sallitut arvot           |
| --------- | ------ | ------------------------ |
| `limit`   | 10     | kokonaisluku 1–100       |
| `offset`  | 0      | kokonaisluku 0–1 000 000 |

Vastaus on `{ "users": [...], "pagination": { "limit": 10, "offset": 0 } }` tai
tehtäville sama rakenne `tasks`-taulukolla. Parametrit annetaan tavallisina
desimaalilukuina ilman etunollia. Tyhjä arvo, desimaalimurto, eksponenttimuoto
ja saman parametrin toistaminen palauttavat 400:n ennen listakyselyä.
Tunnistautuminen tarkistetaan silti ensin.

Listat järjestetään yksikäsitteisen `id`-kentän mukaan, jolloin sivutus on
toistettava muuttumattomassa aineistossa. Rinnakkaiset lisäykset tai poistot
voivat siirtää offset-sivujen rajoja.

### Virheet ja pyyntörajat

| Tila | Merkitys                                                                                     |
| ---- | -------------------------------------------------------------------------------------------- |
| 400  | Virheellinen JSON, kenttä, arvo tai sivutus                                                  |
| 401  | Tunniste puuttuu, ei kelpaa tai on mitätöity; väärät kirjautumistiedot tai nykyinen salasana |
| 403  | Kirjautuneen käyttäjän rooli ei riitä                                                        |
| 404  | Tuntematon reitti, käyttäjä tai tehtävä                                                      |
| 405  | Tunnetun reitin väärä HTTP-metodi; `Allow` kertoo sallitut metodit                           |
| 409  | Varattu sähköposti tai käyttäjähallinnan ristiriita                                          |
| 413  | JSON-runko ylittää 16 KiB:n rajan                                                            |
| 415  | JSON-pyynnön sisältötyyppi on väärä                                                          |
| 429  | Liikaa tunnistautumisyrityksiä; `Retry-After: 900`                                           |
| 500  | Yleinen palvelinvirhe ilman tietokannan tai tunnusten yksityiskohtia                         |

Vastauksissa on `Cache-Control: no-store`. Rekisteröityminen, kirjautuminen ja
oman salasanan vaihto jakavat prosessikohtaisen yritysrajan: 20 pyyntöä 15
minuutissa kutakin TCP-yhteyden vertaisosoitetta kohti. Palvelin ei luota
asiakkaan `X-Forwarded-For`-otsakkeeseen. Välityspalvelimen takana monet
käyttäjät voivat jakaa saman osoitteen; sovi tällöin reunapalvelimen käyttöön
sopivat rajat. Prosessien välistä jaettua yrityslaskuria ei ole.

## Olemassa olevan kannan päivitys

`db:init` on uuden kannan alustukseen. Ennen päivitystä tarkista, että `.env`
osoittaa haluttuun kantaan. Projektin `migrations/app/` sisältää alkuperäistä
skeemaa kuvaavan `20261208T0616_baseline`-paketin ja sitä laajentavan
`20261208T0620_account_management_rbac`-paketin. Generoidut sopimukset ja
migraatioiden tilannekuvat ovat mukana repositoriossa.

Aiemmasta ORM-skeemasta päivittäessä käytä migraatioketjua:

```sh
deno task migrate
deno task db:verify
```

Lisäävä migraatio säilyttää käyttäjät ja tehtävät. Vanhat käyttäjät saavat
roolin `viewer`, aktiivisuusarvon `true` ja tunnisteversion 0. Niille ei aseteta
salasanaa, joten kirjautuminen onnistuu vasta, kun ylläpitäjä asettaa salasanan
`PATCH /api/users/:id` -pyynnöllä. Luo ensimmäinen ylläpitäjä erikseen
`deno task admin:create` -komennolla käyttäen sähköpostia, jota ei ole jo
kannassa.

Sähköpostien kirjainkoon ja ympäröivien välilyöntien perusteella samat osoitteet
voivat estää uuden uniikin indeksin luonnin. Myös tehtävät, joiden `createdBy`
ei vastaa olemassa olevaa käyttäjää, estävät viiteavaimen luonnin. Ratkaise nämä
ristiriidat nimenomaisesti ennen päivitystä. Migraatio ei poista, yhdistä tai
kirjoita vanhoja tietoja uudelleen automaattisesti.

Kun kehityksessä muutat `src/prisma/contract.ts`-sopimusta, generoi tyypit ja
sopimus uudelleen komennolla `deno task contract:emit`. Suunnittele ja tarkista
seuraava migraatio projektin `migration:plan`- ja `migration:show`-tehtävillä
ennen sen suorittamista.

## Testit

```sh
deno task build
deno task test
```

Tyyppitarkistus ja tavalliset testit eivät tarvitse käynnissä olevaa
PostgreSQL:ää. Yksikkötestit käyttävät muistissa olevia tallennusrajapintoja;
salaus ja JWT tarkistetaan lisäksi oikeilla toteutuksilla. Hegel generoi 100
tapausta kutakin ominaisuutta kohti. Testit kattavat sivutuksen,
PostgreSQL-yhteysasetukset, roolien sallimat ja estämät toiminnot, syötteiden
validoinnin, tilien elinkaaren, tunnisteiden mitätöinnin sekä salasanojen ja
JWT:n virhetilanteet.

`main_test.ts` kattaa alkuperäisen `main.ts`-HTTP-esimerkin. ORM-sovelluksen
varsinainen käynnistyspiste on `src/index.ts`.

### PostgreSQL-integraatiotesti

Käytä **erillistä, uutta testikantaa** ja aseta `.env` osoittamaan siihen. Älä
luo testikantaan ylläpitäjää ennen testiä: testi luo omat tunnuksensa ja
edellyttää, ettei kannassa ole valmiiksi aktiivisia ylläpitäjiä.

```sh
deno task db:init
deno task test:integration
```

Testi käynnistää oikean HTTP-palvelimen satunnaiseen paikalliseen porttiin.
Hegelin 100 sivutuspyyntöä verrataan PostgreSQL-riveistä itsenäisesti
järjestetyn taulukon `slice(offset, offset + limit)` -tulokseen. Lisäksi
testataan oikea kirjautuminen, kaikkien roolien oikeudet, tehtävät,
salasanattomien vanhojen tilien käsittely, salasanan vaihto, uloskirjautuminen
sekä rinnakkaiset rekisteröinnit, salasananvaihdot ja ylläpitäjämuutokset.

Testi siivoaa vain oman ajonsa käyttäjät ja tehtävät sekä sulkee palvelimen ja
tietokantapoolin myös epäonnistuessaan. GitHub Actions on määritetty ajamaan
build, yksikkötestit ja integraatiotesti erillisellä PostgreSQL-palvelulla.
Hegel käyttää natiivikirjastoa, joten testitehtävät antavat Denolle FFI-, luku-
ja ympäristöoikeudet; integraatiotesti tarvitsee myös verkko-oikeuden. Hegelin
testitietokanta on testeissä poistettu käytöstä.

Lisälukemista: [Hegelin TypeScript-ohje](https://hegel.dev/typescript),
[Prisma ORM:n kyselyt](https://www.prisma.io/docs/orm/reference/orm-client),
[Denon npm-yhteensopivuus](https://docs.deno.com/runtime/fundamentals/node/).
