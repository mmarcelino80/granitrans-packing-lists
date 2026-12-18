# Câmara remota · v0.4.0 Desktop

A PR começa na revisão `b394da3d26ed18440baa7e6de704fb41e4baa2cd`. Mantém QR local, WebRTC DataChannel, sinalização com AES-GCM e um Worker independente com Durable Object. A aplicação instalada e o serviço de extração v0.3.3 continuam independentes desta revisão. Esta funcionalidade requer uma sinalização configurada e uma origem HTTPS autorizada.

## Utilização

1. Abra a aplicação desktop e escolha **Câmara remota** junto aos anexos. Se necessário, autentique-se na janela do computador. O QR só aparece depois da autorização. Mantenha essa janela aberta até ao emparelhamento.
2. Na mesma rede Wi-Fi, leia o QR com a câmara normal do iPhone ou Android. Confirme o endereço e abra no Safari ou Chrome. Não fotografe o QR para o guardar. Não o partilhe.
3. Quando aparecer **Computador ligado**, toque em **Fotografar guia**. Fotografe a folha inteira, com luz uniforme. A preferência pela câmara traseira depende do seletor nativo.
4. Amplie se necessário e confirme códigos, letras pequenas e margens. Escolha **Repetir fotografia** ou **Enviar para o computador**. Só avance depois de **Guia recebida no computador** ou da indicação de que já existe na lista.
5. Escolha **Fotografar outra guia** para repetir sem um novo QR. Desligue quando terminar. Verifique a lista de anexos antes de escolher **Analisar guias**. A mensagem junto à lista indica se o ensaio já permite análise.

## Conferência local no computador

O nome e o olho junto a cada anexo abrem o original, também depois de uma análise. Use as setas para mudar de guia e Page Up ou Page Down para mudar de página. A roda amplia a zona apontada e o arrasto desloca a folha. Use R para rodar, 1 para o tamanho original, 0 para ajustar e Escape para fechar. A rotação não modifica a imagem enviada para leitura. Remover tem o mesmo efeito na janela e na lista, incluindo a revisão da descarga afetada.

O módulo e a folha de estilos do visualizador só são pedidos ao abrir uma guia. Para um PDF, o leitor carrega localmente os módulos, fontes e descodificadores JavaScript de `pdfjs-dist@6.5.438` em `assets/pdfjs/`, com as licenças da distribuição. Os três módulos minificados de `build/` conservam os bytes originais e omitem `.min` no nome. A página é desenhada num canvas sem formulários interativos ou ligações. A aplicação não guarda uma cópia do documento. O original permanece na lista até à remoção ou à criação de uma nova lista.

## Ensaio de leitura

O empacotador mantém o modo inicial de transferência por omissão. Com o endereço de sinalização do ensaio, `--mode catalog` permite instalar o catálogo local e verificar os anexos com a análise desativada. Só usar `--mode full` após validar o [serviço independente de leitura](trial/README.md). O pacote usa uma lista explícita de recursos. Nunca incluir o CSV, o diretório de trabalho ou ficheiros de configuração privados. Instalar o catálogo nas Definições do Edge na origem de ensaio, separada da produção. Usar até três originais escolhidos pelo operador. A leitura exige o clique em **Analisar guias**.

As medições de desempenho ficam na memória da página e contêm apenas tempos. Em `granitrans-camera`, a preparação no telefone é comunicada como duração, a transferência é medida entre a chegada do cabeçalho e a do último bloco e a validação é medida no computador. Não se subtraem relógios de dispositivos diferentes. Em `granitrans-analysis`, os tempos por pedido e por resposta validada do fornecedor podem sobrepor-se. A apresentação mede a atualização da interface, sem estimar o tempo de pintura do monitor. A resposta do fornecedor inclui validação no serviço de leitura.

O seletor normal permite usar a resolução da câmara e dispensa uma instalação. O acesso direto a uma câmara de vídeo exigiria outra autorização e a captura de um fotograma poderia perder detalhe. Mantém-se um toque explícito de envio depois da conferência. Não há toque de confirmação adicional para voltar a fotografar. O sistema pode conservar a fotografia ou metadados EXIF, incluindo localização, consoante as definições. Os originais compatíveis mantêm esses metadados, tal como os anexos manuais.

## Decisões da revisão

- A versão inicial aceitava a criação de sessões com origem e IP. A janela separada de [sinalização](signal/README.md) verifica o Access do próprio serviço e cria a sala apenas depois de confirmar a origem e a janela de abertura. O PC não recebe nem envia cookies do telefone. A janela usa o seu próprio contexto para evitar depender de cookies de terceiros.
- O identificador efémero e a chave local AES-256 aleatória seguem no fragmento do convite. O servidor conhece o identificador, sem a chave. O telefone retira o fragmento do endereço. O QR tem uma validade máxima de 120 segundos e perde utilidade na primeira ligação. Quem conseguir ver o convite antes do utilizador pode tentar ser o primeiro. Nesse caso desligue e gere novo QR.
- A negociação usa apenas dados, sem vídeo, áudio, STUN ou TURN externos. A descrição de cada par é autenticada por sala e sentido. A aplicação encerra as duas ligações WebSocket assim que o canal ordenado e fiável fica ativo. O canal de dados WebRTC usa DTLS. Os anexos seguem diretamente do telefone para o computador em blocos até 16 KiB, com limite da fila de saída.
- A validação anterior confiava na assinatura inicial e convertia sempre PNG. Agora os cabeçalhos, dimensões, estrutura, integridade e descodificação são verificados. O envio aceita apenas JPEG ou PNG até 10 MiB, 36 milhões de píxeis e 12 000 píxeis por lado, alinhado com os limites da extração. São preservados os originais compatíveis. Uma sequência auxiliar HDR ou vídeo reconhecível após o JPEG é removida. A aplicação não envia a sequência.
- No telefone, a entrada é limitada a 32 MiB, 50 milhões de píxeis e 16 384 píxeis por lado. HEIC e HEIF dependem do descodificador nativo. A conversão para JPEG usa a orientação já aplicada pelo navegador, qualidade 0,96 até 0,88 e redução adaptativa só se necessária. Uma falha de memória ou de codec requer repetir em JPEG com resolução normal. A pré-visualização apresenta a versão a enviar. A legibilidade é confirmada pelo operador.
- As referências a imagens e os blocos parciais são libertados no fecho. A câmara admite novos anexos até 50 ficheiros e 150 MiB no lote, incluindo os ficheiros manuais para calcular a margem. Não altera os limites do fluxo manual nem as quotas de análise. Máximo de 100 tentativas por ligação, incluindo duplicados.
- A análise fica bloqueada desde os metadados até ao fim da verificação. O computador verifica comprimento, ordem, SHA-256, tipo e imagem antes de anexar. A confirmação inclui o identificador sequencial da tentativa e o resumo dos bytes. A deteção de duplicados compara bytes, incluindo anexos manuais. Duas fotografias diferentes da mesma folha podem ter bytes diferentes.
- Uma receção parcial expira em 45 segundos. Se faltar a confirmação após o envio, a fotografia fica disponível para nova tentativa enquanto o canal estiver ligado. Uma interrupção breve pode recuperar pelo próprio WebRTC. Depois de perda definitiva, volte a emparelhar e confira o último anexo antes de repetir. Nenhuma sessão antiga é recuperada. Os anexos anteriores permanecem no PC.
- O encerramento ocorre ao desligar, ao confirmar nova lista, ao iniciar a análise, ao sair da página ou após dez minutos de inatividade. Trocar de aplicação ou abrir o seletor de câmara pode ocultar a página. O regresso volta a verificar o prazo absoluto. Se o sistema terminar o Safari, a página pode perder uma fotografia por enviar. A suspensão do sistema pode adiar eventos de encerramento. Os prazos também são verificados ao receber mensagens.

## Validação local em Windows

Na cópia isolada, usar as versões fixadas em `worker/package-lock.json`. O ensaio de integração usa Python com Playwright, Pillow e psutil. Requer as portas 8080 e 8787 livres em loopback. Não disponibilizar este ensaio na rede. A autenticação local é simulada.

```powershell
npm.cmd --offline --prefix worker ci --ignore-scripts --no-audit --no-fund
npm.cmd --offline --prefix worker run build
npm.cmd --offline --prefix worker run test:runtime
node remote/signal/build.mjs --local
.\worker\node_modules\.bin\workerd.cmd test remote/signal/local.capnp
node --test --test-reporter=spec
python.exe -B -m unittest discover -s tests -v
$env:CHROMIUM = 'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe'
python.exe -B tests/remote_camera.py
```

O último teste usa duas páginas em contextos independentes, o navegador e o WebRTC reais, o Worker local, o coordenador em memória e credenciais sintéticas. A página do telefone é uma janela estreita do navegador do Windows. O modo autónomo é simulado. O leitor Python interpreta os módulos do canvas e verifica a paridade independentemente do gerador. As fotografias são sintéticas. A variável opcional `CAMERA_REPORT` seleciona uma pasta privada fora do Git para capturas de teste e medições. Os convites dessa execução deixam de funcionar após o ensaio. Não versionar as capturas.

## Teste em dispositivos físicos · requer autorização

Uma página em loopback não está acessível no telefone. Uma origem HTTP por IP local não assegura o contexto necessário a Web Crypto. Usar dois endereços de teste HTTPS separados com certificado gerido, um para os ficheiros estáticos e outro para a sinalização. Não servir a raiz do projeto, um túnel para os testes nem uma cópia com a autenticação simulada.

1. Preparar os recursos estáticos com `python.exe -B tools/camera_preview.py SHA_COMPLETO PASTA_NOVA_FORA_DO_GIT --signal https://nome-de-ensaio.conta.workers.dev`. O comando lê apenas objetos Git da lista autorizada e cria um diretório local. Os módulos de análise e catálogo são substituídos por implementações inativas. Verificar os endereços e a CSP, a inexistência de ficheiros privados e o manifesto dos recursos antes de qualquer publicação.
2. Após autorização, preparar os recursos isolados descritos em [sinalização](signal/README.md), incluindo Access para o PC e verificação de JWT. Associar o domínio exato da página à sinalização. Verificar as recusas sem sessão e a negociação com conta permitida. Não reutilizar credenciais da extração.
3. Abrir o endereço HTTPS do ensaio no Edge. Usar uma folha fictícia com letras pequenas, zeros à esquerda e texto nos quatro cantos. Repetir em Safari no iPhone e Chrome Android, vertical e horizontal, com a rede da empresa. Testar a passagem a segundo plano, uma chamada, o bloqueio do ecrã, a perda de Wi-Fi e uma tentativa de outro telefone. Conferir a fotografia no PC. Repetir em modo instalado de teste antes da aprovação.
4. Se a janela não abrir ou o QR não aparecer, verificar os requisitos do Access e de janelas do Edge. Se o QR for lido mas os dispositivos não se ligarem, confirmar com a equipa de rede as políticas de isolamento, mDNS, ICE, UDP e VPN. Não desativar proteções. Se não existir caminho direto, manter a anexação manual. Um relay TURN ou armazenamento intermediário exigiriam nova avaliação e autorização prévia.
5. No fim, desativar os endereços de teste, fechar as sessões e remover apenas os recursos temporários autorizados. Seguir também a remoção no [procedimento da leitura](trial/README.md) caso este serviço esteja ativo. Não apagar dados do site de produção.

## Publicação e reversão · requerem aprovação separada

Verificar o SHA final, a base, a árvore, testes e ficheiros da PR. Guardar a revisão anterior do Pages, os hashes dos recursos e o estado do Worker de extração. Antes de integrar, preparar e validar a sinalização definitiva com credenciais próprias e Access dedicado. O Worker de extração não necessita de publicação. Confirmar que os recursos estáticos incluem as páginas, módulos, estilos e licença em `remote/`, excluindo `remote/signal/`, ensaios, configurações e ficheiros privados. Se a origem do Pages publicar a árvore por inteiro, definir e validar primeiro a exclusão na configuração de publicação.

Só depois integrar a revisão aprovada com condição sobre o SHA, aguardar o Pages, comparar os bytes, validar PWA, autenticação, telefone, fluxo mobile e persistência do catálogo. Não limpar os dados do Edge.

Se a sinalização falhar antes da integração, desativá-la e manter a v0.3.3. Depois da integração, reverter por PR o commit de integração usando o primeiro pai como referência, verificar os 38 endereços da v0.3.3 e desativar a sinalização. Perante risco de segurança, suspender primeiro o novo serviço. Não reescrever histórico, repor o Worker de extração, alterar quotas ou remover o catálogo.
