# Ontologia Web Viewer

Webová aplikácia (Flask + RDFLib) na vizualizáciu ontológie, pripravená na nasadenie na Render.

## Lokálne spustenie
```bash
uv sync
uv run ontologia-proj
```

## Nasadenie na Render
1. Nahraj tento priečinok na GitHub.
2. Na [render.com](https://render.com) vyber **New +** -> **Blueprint** (alebo **Web Service**).
3. Pripoj svoj GitHub repozitár – súbor `render.yaml` automaticky nastaví build aj štart aplikácie.
