// Testes de UNIDADE (sem banco) da plataforma de videoaulas (#12): leitura da URL do video, o DTO
// e os ajustes por ambiente do cadastro aberto.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  cadastroAberto,
  cadastrosNaJanela,
  CADASTROS_NA_JANELA_PADRAO,
  lerVideo,
  paraDto,
} from '../../src/models/aula.model.js';

const YT = 'https://www.youtube-nocookie.com/embed/KoimlJYKiHE';

describe('lerVideo', () => {
  it('YouTube em todas as formas vira o embed sem cookies', () => {
    for (const u of [
      'https://www.youtube.com/watch?v=KoimlJYKiHE',
      'https://youtube.com/watch?v=KoimlJYKiHE&t=10s',
      'https://m.youtube.com/watch?v=KoimlJYKiHE',
      'https://youtu.be/KoimlJYKiHE',
      'https://www.youtube.com/embed/KoimlJYKiHE',
      'https://www.youtube.com/shorts/KoimlJYKiHE',
      ' https://www.youtube-nocookie.com/embed/KoimlJYKiHE ',
    ]) assert.deepEqual(lerVideo(u), { tipo: 'youtube', url: YT }, u);
  });

  it('Vimeo vira o player oficial', () => {
    for (const u of ['https://vimeo.com/76979871', 'https://www.vimeo.com/76979871', 'https://player.vimeo.com/video/76979871'])
      assert.deepEqual(lerVideo(u), { tipo: 'vimeo', url: 'https://player.vimeo.com/video/76979871' }, u);
  });

  it('arquivo estático .mp4/.webm por https', () => {
    assert.deepEqual(lerVideo('https://cdn.exemplo.com/a/b.MP4'), { tipo: 'arquivo', url: 'https://cdn.exemplo.com/a/b.MP4' });
    assert.equal(lerVideo('https://cdn.exemplo.com/b.webm')?.tipo, 'arquivo');
  });

  it('recusa o que não é um vídeo aceito', () => {
    for (const u of [
      '',
      'não é url',
      'http://youtu.be/KoimlJYKiHE',
      'javascript:alert(1)',
      'data:video/mp4;base64,AAAA',
      'https://www.youtube.com/watch?v=curto',
      'https://www.youtube.com/watch',
      'https://www.youtube.com/embed/KoimlJYKiHE/extra',
      'https://www.youtube.com/playlist?list=PL123',
      'https://youtu.be/KoimlJYKiHE/x',
      'https://youtu.be.evil.com/KoimlJYKiHE',
      'https://vimeo.com/abc',
      'https://vimeo.com/1/2',
      'https://player.vimeo.com/x/76979871',
      'https://user:pw@cdn.exemplo.com/a.mp4',
      'https://cdn.exemplo.com:444/a.mp4',
      'https://cdn.exemplo.com/a.mp4?token=1',
      'https://cdn.exemplo.com/a.mp4#t=1',
      'https://cdn.exemplo.com/a.avi',
      'https://cdn.exemplo.com/pagina.html',
    ]) assert.equal(lerVideo(u), null, u);
  });
});

describe('paraDto', () => {
  const base = { id: 'a', titulo: 'T', descricao: 'D', fonte: null, ordem: 1, criadoEm: new Date(), atualizadoEm: new Date() };

  it('monta o vídeo canônico e o progresso', () => {
    const quando = new Date('2026-12-05T10:00:00Z');
    const d = paraDto({ ...base, videoUrl: YT }, quando);
    assert.deepEqual(d.video, { tipo: 'youtube', url: YT });
    assert.equal(d.concluida, true);
    assert.equal(d.concluidaEm, '2026-12-05T10:00:00.000Z');
    assert.equal(paraDto({ ...base, videoUrl: YT }, null).concluida, false);
  });

  it('URL gravada fora do formato (por SQL) nunca vira iframe: sai como arquivo', () => {
    assert.equal(paraDto({ ...base, videoUrl: 'https://evil.example.com/x' }, null).video.tipo, 'arquivo');
  });
});

describe('ajustes por ambiente', () => {
  it('cadastro aberto por padrão; AULAS_CADASTRO_ABERTO=0 fecha', () => {
    delete process.env.AULAS_CADASTRO_ABERTO;
    assert.equal(cadastroAberto(), true);
    process.env.AULAS_CADASTRO_ABERTO = '0';
    assert.equal(cadastroAberto(), false);
    delete process.env.AULAS_CADASTRO_ABERTO;
  });

  it('teto por hora: inteiro de 1 a 10000, senão o padrão', () => {
    for (const [v, esperado] of [[undefined, CADASTROS_NA_JANELA_PADRAO], ['7', 7], ['0', CADASTROS_NA_JANELA_PADRAO], ['1.5', CADASTROS_NA_JANELA_PADRAO], ['x', CADASTROS_NA_JANELA_PADRAO], ['10001', CADASTROS_NA_JANELA_PADRAO]] as const) {
      if (v === undefined) delete process.env.AULAS_CADASTROS_POR_HORA;
      else process.env.AULAS_CADASTROS_POR_HORA = v;
      assert.equal(cadastrosNaJanela(), esperado, String(v));
    }
    delete process.env.AULAS_CADASTROS_POR_HORA;
  });
});
