# Raky Figurinhas

Bot independente de WhatsApp dedicado exclusivamente ao comando `/figaudio`.

- `/figaudio`: responda a um vídeo com áudio (até 10 segundos) para criar uma figurinha animada com o som original.

## Render

Crie um serviço Web usando este repositório e selecione **Docker** como ambiente (o Dockerfile instala o FFmpeg necessário).

Variáveis:
- `WHATSAPP_PHONE_NUMBER`: número com país + DDD + telefone, somente números.
- `ALLOWED_GROUPS`: IDs dos grupos autorizados, separados por vírgula. Exemplo: `120363000000000000@g.us,120363111111111111@g.us`.

**Importante:** sem `ALLOWED_GROUPS` configurado, o bot ignora todas as mensagens. Ele só processa comandos em grupos listados. Não baixa mídia de outros grupos.

A sessão é gravada localmente em `assets/auth/baileys`; em hospedagens com disco efêmero pode ser necessário parear novamente após reinicializações ou deploys.
