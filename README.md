# Raky Figurinhas

Bot independente de WhatsApp com somente dois comandos:

- `/s`: cria figurinha de imagem ou vídeo (até 10 segundos).
- `/figaudio`: cria figurinha animada com áudio a partir de um vídeo com som (até 10 segundos).

## Render

Crie um serviço Web usando este repositório e selecione **Docker** como ambiente (o Dockerfile instala o FFmpeg necessário).

- Dockerfile: `Dockerfile`
- Variável obrigatória no primeiro pareamento: `WHATSAPP_PHONE_NUMBER`
- Valor: número com país + DDD + telefone, somente números (ex.: `5511999999999`).

O código de pareamento aparece nos logs do serviço. No WhatsApp, abra **Aparelhos conectados > Conectar aparelho > Conectar com número de telefone**.

Não há Upstash, banco de dados, menu de outros comandos nem recursos do bot de divulgação. A sessão é gravada localmente em `assets/auth/baileys`; em hospedagens com disco efêmero pode ser necessário parear novamente após reinicializações ou deploys.

## Uso

Responda a uma imagem ou vídeo com `/s`, ou envie a mídia com esse comando na legenda.
Responda a um vídeo com áudio com `/figaudio`.
