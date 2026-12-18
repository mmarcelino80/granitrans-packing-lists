# Desktop v0.4.0

A Câmara Remota utiliza uma sessão curta. Digitalize o QR no telefone,
mantenha a página aberta e confirme a receção no computador. Só o botão
Analisar guias inicia a leitura. A comunicação direta requer uma rede
compatível com WebRTC. Pode sempre anexar ou colar os ficheiros.

A aplicação lê o QR fiscal localmente com zxing-wasm 3.1.9 (leitor IIFE
e WASM da distribuição npm, licença MIT, baseado em ZXing-C++ Apache 2.0).
Não abre endereços encontrados nos documentos. Um identificador divergente
exige conferência. O QR não autentica a assinatura fiscal. Sem uma leitura
válida mantém-se a extração. O catálogo permanece no perfil do navegador.

## Operação

1. Confirmar as revisões anteriores do Pages e do Worker, o plano gratuito,
   as quotas, os segredos e o Access em /pc, /pc/socket, /auth, /session-check e /extract.
2. Compilar remote/signal/build.mjs e publicar granitrans-camera com PHONE_ONLY
   e Room. O Worker de sinalização recusa pedidos externos a /pc.
3. Na cópia privada de publicação, acrescentar worker/camera-binding.toml à
   configuração de produção validada. Manter a versão anterior para reversão.
   Compilar a partir da árvore completa, incluindo remote/signal/popup.mjs.
   Carregar uma versão sem tráfego e comparar bindings antes da ativação.
4. Validar o Worker e o Access, integrar a revisão verificada e conferir
   os recursos do Pages e a aplicação instalada sem limpar os dados do site.
5. Se necessário, restaurar a versão anterior do Worker, reverter a integração
   com um commit inverso e confirmar os recursos anteriores. Não apagar
   objetos, reservas, dados do utilizador ou segredos.

O desktop usa o esquema compacto com esforço medium. O telefone da Câmara
Remota é independente do fluxo logístico francês. Os testes de integração
são locais, com serviços simulados. A leitura paga exige intervenção explícita.
