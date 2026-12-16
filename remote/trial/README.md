# Leitura das três guias do ensaio v0.4.0

Este serviço de ensaio usa uma origem HTTPS exclusiva e uma aplicação Cloudflare Access própria. A sinalização da câmara, a leitura do ensaio e a leitura de produção mantêm endereços distintos. O catálogo é consultado pelo computador. A pré-visualização não inicia pedidos de leitura.

## Compilação e testes locais

Na raiz da cópia da PR, com as dependências fixadas em `worker/package-lock.json` já instaladas, executar em PowerShell

```powershell
node --test remote/trial/worker.test.mjs
node remote/trial/build.mjs
```

O único módulo de publicação é `remote/trial/.generated/worker.mjs`, compilado localmente. Não incluir este diretório no site estático. O compilador dirige apenas a importação da segurança em `worker/index.mjs` para o adaptador de quotas do ensaio. A autenticação, o cálculo da impressão digital dos bytes, a validação e a leitura são os do projeto. Executar a entrada sem o adaptador impossibilita a reserva e a chamada ao fornecedor. Os testes usam chaves sintéticas e respostas locais.

## Configuração isolada

- Manter o endereço do Worker protegido pelo Access em todos os caminhos, sem pré-visualizações alternativas. Confirmar a mesma audiência dedicada em `/auth`, `/session-check` e `/extract`. Desativar a observabilidade. Validar que o utilizador do ensaio é o único autorizado no Access e no parâmetro privado `ALLOWED_EMAILS`.
- Definir `APP_ORIGIN` para a página de ensaio e `WORKER_ORIGIN` para este serviço de leitura. As duas origens são HTTPS diferentes em `workers.dev`, sem caminho nem barra final. A página abre a janela de autenticação quando o utilizador pede a análise. A janela transmite o ficheiro na sua própria origem depois de validar a sessão. O Worker só aceita a leitura em modo desktop.
- Usar `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD` e `SESSION_SECRET` próprios do ensaio. Gerar pelo menos 32 bytes aleatórios para a assinatura da sessão. Manter `OPENAI_API_KEY` como segredo exclusivo deste Worker. Nunca a incluir no frontend, em ficheiros públicos ou nos testes. A leitura exige `EXTRACTION_ENABLED` igual a `true` e a presença de uma chave. Sem estes requisitos ou sem um dos contadores, a janela falha antes de pedir anexos. Este controlo não comprova o saldo nem as permissões da chave.
- Associar `TRIAL_LIMIT` à classe local `TrialLimit` com migração SQLite em `new_sqlite_classes`. O limite de três reservas aplica-se à totalidade do ensaio, mesmo após recarregar a aplicação ou mudar de dia. Conservar o namespace e a instância durante todo o ensaio.
- Associar `USAGE_QUOTA` à classe externa `QuotaCounter` com `script_name` do serviço de leitura da Granitrans. Os valores `QUOTA_PER_USER_DAILY` e `QUOTA_GLOBAL_DAILY` são as cadeias `25` e `50`. As tentativas aceites usam a quota diária UTC comum. Não criar uma segunda quota diária nem migrar ou publicar o serviço de produção.

## Reservas, precisão e remoção

O contador do ensaio reserva atomicamente uma vaga por conteúdo e por identificador de tentativa. Guarda no máximo três pares de impressões digitais, sem ficheiros, nomes ou emails. Um reenvio dos mesmos bytes com outro nome ou uma tentativa com o mesmo identificador não volta a consumir a quota diária. Duas fotografias diferentes da mesma folha podem ter bytes diferentes e contar como duas guias.

A reserva do ensaio precede a reserva diária. Os contadores são distintos e não partilham uma transação. Por precaução, uma recusa da quota diária ou falha posterior pode ocupar uma das três vagas. Uma resposta em falta não autoriza repetição automática. A duração numérica `trialUpstreamMs` acompanha apenas os resultados válidos e mede o intervalo entre o início do pedido ao fornecedor e a obtenção do resultado validado no Worker.

Para desativar, fechar a rota de leitura do ensaio e retirar apenas o Worker, os seus segredos exclusivos, a sua aplicação Access e o respetivo namespace de ensaio. Preservar o contador diário externo e quaisquer políticas partilhadas. Não recriar o contador do ensaio para repetir pedidos já reservados.
