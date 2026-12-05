#!/bin/sh
# "Estação" da validação do agente (B08): um Ubuntu limpo que roda o instalador de verdade
# (agente/instalar-agente.sh, com o .deb oficial e o SHA-256 conferido) e depois o osqueryd.
# Sem systemd no contêiner, o serviço não é ligado (--sem-servico): o osqueryd roda em primeiro
# plano, com as flags que o instalador gravou. O segredo chega por BALUARTE_ENROLL_SECRET.
set -eu

sh /baluarte/agente/instalar-agente.sh \
  --servidor "${SERVIDOR:-app:443}" \
  --ca /baluarte/ca.crt \
  --pacote /baluarte/osquery.deb \
  --sem-servico

echo "[estacao] arquivos gravados pelo instalador:"
ls -l /etc/osquery/
echo "[estacao] flags efetivas:"
grep '^--' /etc/osquery/osquery.flags

# Uma porta em escuta de verdade (o Ubuntu mínimo não tem nenhuma), para a coleta de portas
# ter o que mostrar. perl-base é essencial no Ubuntu, então não precisa instalar nada.
perl -MIO::Socket::INET -e '$s = IO::Socket::INET->new(LocalPort => 8022, Listen => 5, ReuseAddr => 1) or die "porta: $!"; while ($c = $s->accept) { close $c }' &

# W02: arquivos para a procura de malware nas pastas de risco. O marcador de teste do Baluarte é
# inofensivo (só texto) e é montado em partes aqui dentro do contêiner descartável. O segundo
# arquivo tem um conteúdo fixo cujo SHA-256 a API recebe em AGENTE_MALWARE_HASHES; ele é apagado
# depois de MALWARE_REMOVER_APOS_S para a conferência ver a coleta seguinte sem ele.
mkdir -p /home/val/Downloads
printf '%s-%s-%s-%s-%s-%s\n' BALUARTE TESTE AMEACA 0001 ARQUIVO INOFENSIVO > /home/val/Downloads/marcador.txt
printf '%s\n' "${HASH_CONTEUDO:?}" > /tmp/conhecido.bin
echo "[estacao] arquivos de teste da procura de malware criados"
( sleep "${MALWARE_REMOVER_APOS_S:-200}"; rm -f /tmp/conhecido.bin; echo "[estacao] /tmp/conhecido.bin apagado" ) &

# --logger_tls_period=10 só para a validação não esperar 60 s por envio (vale a última flag).
exec /opt/osquery/bin/osqueryd --flagfile /etc/osquery/osquery.flags --logger_tls_period=10 --verbose
