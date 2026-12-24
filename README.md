# Карта зарядок для Telegram

Личная карта зарядных станций Беларуси. Сервер не нужен, это несколько файлов:

- `index.html`, `app.js` — страница с картой;
- `lib.js`, `lib.css` — библиотеки карты, менять их не нужно;
- `stations.geojson` — станции из OpenStreetMap;
- `my.geojson` — ваши собственные точки.

## Как запустить

1. На github.com создайте **публичный** репозиторий, например `zaryadki`.
2. Нажмите **Add file → Upload files**, перетащите туда все файлы из этой папки и нажмите **Commit changes**.
3. Откройте **Settings → Pages**, выберите **Deploy from a branch**, ветку `main`, папку `/ (root)` и нажмите **Save**.
4. Через пару минут карта откроется по адресу `https://ВАШ_ЛОГИН.github.io/zaryadki/`. Проверьте её в браузере телефона.
5. В Telegram откройте @BotFather, отправьте `/newbot` и придумайте боту имя.
6. Отправьте `/setmenubutton`, выберите бота, пришлите адрес страницы, затем текст кнопки, например «Зарядки».
7. Откройте своего бота и нажмите кнопку рядом с полем ввода.

Страница видна всем, у кого есть адрес. Не пишите в `my.geojson` ничего личного.

## Как добавить свою станцию

Откройте `my.geojson` на GitHub, нажмите карандаш и впишите станцию в `features`. Сначала долгота, потом широта:

```json
{
  "type": "FeatureCollection",
  "features": [
    {
      "type": "Feature",
      "properties": {
        "network": "forEVo",
        "name": "Название или адрес",
        "socket:gb_dc": "2",
        "socket:gb_dc:output": "120",
        "socket:type2_combo": "1",
        "socket:type2_combo:output": "60"
      },
      "geometry": { "type": "Point", "coordinates": [27.5615, 53.9023] }
    }
  ]
}
```

Между станциями ставьте запятую. Разъёмы: `type2_combo` это CCS2, `gb_dc` это GB/T, `type2` это Type 2, `chademo` это CHAdeMO. Число после разъёма — количество, `output` — мощность в кВт.

## Как обновить станции

Выполните на overpass-turbo.eu тот же запрос, экспортируйте GeoJSON, переименуйте файл в `stations.geojson` и загрузите вместо старого.

Данные: EVRACE (использовано с устного согласия, формальное соглашение будет оформлено отдельно) и © участники OpenStreetMap, лицензия ODbL. Подложка: OpenFreeMap, OpenMapTiles. Адреса рядом со станциями: Nominatim. Библиотеки: Leaflet, Leaflet.markercluster, MapLibre GL JS.
