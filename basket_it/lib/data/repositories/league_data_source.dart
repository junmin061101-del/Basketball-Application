import 'dart:convert';

import 'package:flutter/material.dart' show Color;
import 'package:http/http.dart' as http;

import '../../core/utils/team_label.dart';
import '../models/game.dart';
import '../models/player.dart';
import '../models/player_game_stats.dart';
import '../models/player_season_stats.dart';
import '../models/team.dart';
import '../models/team_season_stats.dart';
import '../models/team_standing.dart';

/// GitHub Actions가 모아 GitHub Pages에 올려둔 리그 데이터를 읽는다.
///
/// NBA는 ESPN에서, KBL은 KBL 공식 홈페이지가 쓰는 API에서 모은다. 두 원본
/// 모두 앱이 직접 부를 수 없어(CORS가 없거나 전용 헤더가 필요하다) 수집기가
/// 같은 모양의 정적 JSON으로 만들어 두고, 앱은 이 클래스 하나로 읽는다.
/// 한 번 읽은 결과는 메모리에 들고 있어 화면을 오갈 때마다 다시 받지 않는다.
class LeagueDataSource {
  static const kblBaseUrl = String.fromEnvironment(
    'KBL_BASE_URL',
    defaultValue:
        'https://junmin061101-del.github.io/Basketball-Application/kbl',
  );

  /// NBA 경기 결과·일정(BALLDONTLIE, 수집기가 모은다). 승부예측에만 쓴다.
  static const nbaBaseUrl = String.fromEnvironment(
    'NBA_BASE_URL',
    defaultValue:
        'https://junmin061101-del.github.io/Basketball-Application/nba',
  );

  final String baseUrl;

  /// 오류 문구에 넣는 리그 이름("NBA", "KBL").
  final String leagueLabel;

  /// 경기 id 앞에 붙인다. NBA 경기 id가 KBL 경기 id와 겹치지 않게(투표 문서 id에 쓰인다).
  final String gameIdPrefix;
  final http.Client _client;

  LeagueDataSource({
    required this.baseUrl,
    required this.leagueLabel,
    this.gameIdPrefix = '',
    http.Client? client,
  }) : _client = client ?? http.Client();

  LeagueDataSource.kbl({http.Client? client})
    : this(baseUrl: kblBaseUrl, leagueLabel: 'KBL', client: client);

  LeagueDataSource.nba({http.Client? client})
    : this(
        baseUrl: nbaBaseUrl,
        leagueLabel: 'NBA',
        gameIdPrefix: 'nba-',
        client: client,
      );

  final Map<String, Future<Map<dynamic, dynamic>>> _cache = {};
  final Map<String, DateTime> _fetchedAt = {};

  /// 이미 만든 모델(경기·선수 목록)을 들고 있는 곳. 값은 (만든 시점의
  /// [_generation], 결과)이고, 문서를 새로 받으면 한꺼번에 버린다.
  final Map<String, (int, Future<Object?>)> _memo = {};
  int _generation = 0;

  /// 경기 결과처럼 그날그날 바뀌는 문서는 이 시간이 지나면 다시 받는다.
  /// 팀·선수 명단처럼 시즌 내내 그대로인 것은 한 번만 받는다.
  static const _freshFor = Duration(minutes: 2);

  static bool _changesOften(String path) =>
      path == 'games' ||
      path == 'standings' ||
      path == 'leaders' ||
      path.startsWith('boxscores/');

  /// `<name>.json`을 읽어 그 안의 `<name>` 배열을 준다.
  Future<List<dynamic>> _load(String name) async {
    final doc = await _loadDoc(name);
    final list = doc[name];
    return list is List ? list : const [];
  }

  /// 자주 바뀌는 문서가 [_freshFor]만큼 지났으면 버린다(다음에 다시 받는다).
  /// 그 문서로 만든 모델도 함께 버린다.
  void _dropIfStale(String path) {
    final fetchedAt = _fetchedAt[path];
    if (fetchedAt == null || !_changesOften(path)) return;
    if (DateTime.now().difference(fetchedAt) <= _freshFor) return;
    _cache.remove(path);
    _fetchedAt.remove(path);
    _dropModels();
  }

  /// 문서를 새로 받아야 하므로, 그 문서에서 만든 모델을 전부 버린다.
  void _dropModels() {
    _generation++;
    _memo.clear();
  }

  /// `<path>.json` 문서 전체를 읽는다. 결과는 캐시한다.
  Future<Map<dynamic, dynamic>> _loadDoc(String path) {
    _dropIfStale(path);
    final cached = _cache[path];
    if (cached != null) return cached;

    _fetchedAt[path] ??= DateTime.now();
    final future = _fetchDoc(path);
    _cache[path] = future;
    // 실패한 응답은 캐시에 남기지 않는다. 남기면 "다시 시도"를 눌러도 같은
    // 실패를 돌려주고, 시즌 내내 바뀌지 않는 문서는 앱을 다시 켤 때까지
    // 실패한 채로 굳는다.
    future.then<void>(
      (_) {},
      onError: (Object error, StackTrace stack) {
        if (identical(_cache[path], future)) {
          _cache.remove(path);
          _fetchedAt.remove(path);
          _dropModels();
        }
      },
    );
    return future;
  }

  Future<Map<dynamic, dynamic>> _fetchDoc(String path) async {
    final uri = Uri.parse('$baseUrl/$path.json');
    final http.Response response;
    try {
      response = await _client.get(uri).timeout(const Duration(seconds: 20));
    } catch (_) {
      throw const LeagueDataUnavailableException('네트워크 연결을 확인해주세요.');
    }
    if (response.statusCode == 404) {
      throw LeagueDataUnavailableException('아직 $leagueLabel 데이터가 준비되지 않았어요.');
    }
    if (response.statusCode != 200) {
      throw LeagueDataUnavailableException('$leagueLabel 데이터를 불러오지 못했어요.');
    }
    try {
      final decoded = jsonDecode(utf8.decode(response.bodyBytes));
      return decoded is Map ? decoded : const {};
    } catch (_) {
      throw LeagueDataUnavailableException('$leagueLabel 데이터 형식을 읽지 못했어요.');
    }
  }

  /// 같은 문서에서 만든 모델은 다시 만들지 않고 그대로 준다.
  ///
  /// 870경기·226명을 화면을 열 때마다, 실시간 점수가 들어올 때마다 다시 만들면
  /// 그만큼 UI 스레드가 멈춘다. JSON 해석은 [_cache]가, 모델 만들기는 이곳이
  /// 맡고, 문서를 새로 받았을 때만([_dropModels]) 다시 만든다.
  Future<T> _memoized<T>(
    String key,
    Future<T> Function() build, {
    String? doc,
  }) {
    _dropIfStale(doc ?? key);
    final hit = _memo[key];
    if (hit != null && hit.$1 == _generation) return hit.$2 as Future<T>;
    final future = build();
    _memo[key] = (_generation, future);
    return future;
  }

  /// 다음에 다시 받아오도록 캐시를 버린다.
  void invalidate() {
    _cache.clear();
    _fetchedAt.clear();
    _dropModels();
  }

  Future<List<Team>> teams() => _memoized('teams', () async {
    final rows = await _load('teams');
    return rows.whereType<Map>().map(_toTeam).toList();
  });

  /// 순위표가 어느 시즌 것인지(standings.json의 season / final).
  Future<StandingsSeason> standingsSeason() async {
    final doc = await _loadDoc('standings');
    return StandingsSeason(
      label: doc['season'] as String?,
      isFinal: doc['final'] == true,
    );
  }

  Future<List<TeamStanding>> standings() => _memoized('standings', () async {
    final rows = await _load('standings');
    return rows.whereType<Map>().map((r) {
      return TeamStanding(
        teamId: r['teamId'] as String? ?? '',
        wins: (r['wins'] as num?)?.toInt() ?? 0,
        losses: (r['losses'] as num?)?.toInt() ?? 0,
        gamesBehind: (r['gamesBehind'] as num?)?.toDouble() ?? 0,
        // NBA만 온다("east" / "west"). 예전 수집 결과는 "Eastern Conference".
        conference: r['conference'] as String? ?? '',
        seed: (r['seed'] as num?)?.toInt(),
      );
    }).toList();
  });

  Future<List<Game>> games() => _memoized('games', () async {
    final rows = await _load('games');
    final games = <Game>[];
    for (final row in rows.whereType<Map>()) {
      final startRaw = row['startTime'] as String?;
      final start = startRaw == null ? null : DateTime.tryParse(startRaw);
      if (start == null) continue;
      final local = start.toLocal();
      games.add(
        Game(
          id: '$gameIdPrefix${row['id'] as String? ?? ''}',
          date: DateTime(local.year, local.month, local.day),
          homeTeamId: row['homeTeamId'] as String? ?? '',
          awayTeamId: row['awayTeamId'] as String? ?? '',
          homeScore: (row['homeScore'] as num?)?.toInt() ?? 0,
          awayScore: (row['awayScore'] as num?)?.toInt() ?? 0,
          status: switch (row['status']) {
            'live' => GameStatus.live,
            'finished' => GameStatus.finished,
            _ => GameStatus.scheduled,
          },
          startTime: local,
          liveClock: row['liveClock'] as String?,
        ),
      );
    }
    return games;
  });

  Future<List<Player>> players() => _memoized('players', () async {
    final rows = await _load('players');
    return rows.whereType<Map>().map((r) {
      return Player(
        id: r['id'] as String? ?? '',
        name: r['name'] as String? ?? '',
        teamId: r['teamId'] as String? ?? '',
        position: switch (r['position']) {
          'pg' => PlayerPosition.pg,
          'sg' => PlayerPosition.sg,
          'pf' => PlayerPosition.pf,
          'c' => PlayerPosition.c,
          _ => PlayerPosition.sf,
        },
        backNumber: (r['backNumber'] as num?)?.toInt() ?? 0,
        // 두 원본 모두 팔로워 수를 주지 않는다. 없는 값을 지어내지 않고 0으로 둔다.
        followerCount: 0,
        positionLabel: r['positionLabel'] as String?,
      );
    }).toList();
  });

  /// 지금 로스터에 없는 선수 id. 기록·박스스코어에만 나오는 선수들이다.
  Future<Set<String>> offRosterIds() =>
      _memoized('players/offRoster', () async {
        final rows = await _load('players');
        return {
          for (final r in rows.whereType<Map>())
            if (r['offRoster'] == true) r['id'] as String? ?? '',
        };
      }, doc: 'players');

  /// 선수 사진·신장·대학처럼 Player에 담기지 않는 정보.
  /// KBL은 원본에 신상이 없어 대부분 비어 있다.
  Future<Map<String, PlayerExtra>> playerExtras() =>
      _memoized('players/extras', () async {
        final rows = await _load('players');
        return {
          for (final r in rows.whereType<Map>())
            (r['id'] as String? ?? ''): PlayerExtra(
              headshot: r['headshot'] as String?,
              height: r['height'] as String?,
              weight: r['weight'] as String?,
              college: r['college'] as String?,
              birthDate: r['birthDate'] as String?,
              positionLabel: r['positionLabel'] as String?,
              // 키가 아예 없으면 아직 조회 전, null이면 미지명.
              draftKnown: r.containsKey('draftYear'),
              draftYear: (r['draftYear'] as num?)?.toInt(),
              draftRound: (r['draftRound'] as num?)?.toInt(),
              draftPick: (r['draftPick'] as num?)?.toInt(),
              citizenship: r['citizenship'] as String?,
              birthCountry: r['birthCountry'] as String?,
            ),
        };
      }, doc: 'players');

  /// 이번 시즌 전 선수 평균. 랭킹에 쓴다.
  Future<List<PlayerSeasonStats>> leaders() => _memoized('leaders', () async {
    final doc = await _loadDoc('leaders');
    final season = doc['season'] as String? ?? '';
    final rows = doc['leaders'];
    if (rows is! List) return const [];
    return rows.whereType<Map>().map((r) => _toSeasonStats(r, season)).toList();
  });

  /// 선수별 시즌 평균(최근 시즌이 맨 앞). 수집기가 시즌별 기록까지 모아 두는
  /// 리그(KBL)에서 선수 상세의 시즌별 기록으로 쓴다.
  Future<Map<String, List<PlayerSeasonStats>>> playerSeasons() =>
      _memoized('player_seasons', () async {
        final doc = await _loadDoc('player_seasons');
        final rows = doc['rows'];
        if (rows is! List) return const {};
        final byPlayer = <String, List<PlayerSeasonStats>>{};
        for (final r in rows.whereType<Map>()) {
          final stats = _toSeasonStats(r, r['season'] as String? ?? '');
          byPlayer.putIfAbsent(stats.playerId, () => []).add(stats);
        }
        for (final seasons in byPlayer.values) {
          seasons.sort((a, b) => b.season.compareTo(a.season));
        }
        return byPlayer;
      });

  PlayerSeasonStats _toSeasonStats(Map r, String season) {
    double d(String k) => (r[k] as num?)?.toDouble() ?? 0;
    final reb = d('reb');
    // NBA 벌크 목록은 리바운드 총합만 줘서 공격/수비는 선수별로 따로 받아
    // 온다. 아직 못 받은 선수는 총합이 맞도록 수비 쪽에 담고 표시해 둔다.
    final hasSplit = r['oreb'] is num && r['dreb'] is num;
    return PlayerSeasonStats(
      playerId: r['playerId'] as String? ?? '',
      season: season,
      teamId: r['teamId'] as String? ?? '',
      teamName: r['teamName'] as String?,
      gamesPlayed: (r['gamesPlayed'] as num?)?.toInt() ?? 0,
      minutes: d('minutes'),
      points: d('points'),
      fgm: d('fgm'),
      fga: d('fga'),
      tpm: d('tpm'),
      tpa: d('tpa'),
      ftm: d('ftm'),
      fta: d('fta'),
      oreb: hasSplit ? d('oreb') : 0,
      dreb: hasSplit ? d('dreb') : reb,
      hasReboundSplit: hasSplit,
      ast: d('ast'),
      tov: d('tov'),
      stl: d('stl'),
      blk: d('blk'),
      pf: d('pf'),
      plusMinus: 0,
      doubleDoubles: (r['dd2'] as num?)?.toInt(),
      tripleDoubles: (r['td3'] as num?)?.toInt(),
      gameHigh: (r['gameHigh'] as num?)?.toInt(),
    );
  }

  /// 팀별 시즌 평균.
  Future<List<TeamSeasonStats>> teamStats() =>
      _memoized('team_stats', () async {
        final rows = await _load('team_stats');
        double d(Map r, String k) => (r[k] as num?)?.toDouble() ?? 0;
        return rows.whereType<Map>().map((r) {
          return TeamSeasonStats(
            teamId: r['teamId'] as String? ?? '',
            pointsFor: d(r, 'pointsFor'),
            pointsAgainst: d(r, 'pointsAgainst'),
            rebounds: d(r, 'rebounds'),
            assists: d(r, 'assists'),
            steals: d(r, 'steals'),
            blocks: d(r, 'blocks'),
            fgm: d(r, 'fgm'),
            fga: d(r, 'fga'),
            tpm: d(r, 'tpm'),
            tpa: d(r, 'tpa'),
            ftm: d(r, 'ftm'),
            fta: d(r, 'fta'),
            oreb: d(r, 'oreb'),
            dreb: d(r, 'dreb'),
            tov: d(r, 'tov'),
            pf: d(r, 'pf'),
          );
        }).toList();
      });

  /// 한 경기 박스스코어. 아직 기록이 없는 경기(예정)는 빈 목록.
  Future<List<PlayerGameStats>> boxScore(String gameId) async {
    final Map<dynamic, dynamic> doc;
    try {
      doc = await _loadDoc('boxscores/$gameId');
    } on LeagueDataUnavailableException {
      // 끝나기 전이거나 아직 수집 전인 경기는 파일이 없다.
      _cache.remove('boxscores/$gameId');
      return const [];
    }
    final rows = doc['lines'];
    if (rows is! List) return const [];
    return rows
        .whereType<Map>()
        .map((r) => PlayerGameStats.fromMap(r, gameId))
        .toList();
  }

  Team _toTeam(Map row) {
    final hex = (row['color'] as String? ?? '#1D428A').replaceAll('#', '');
    return Team(
      id: row['id'] as String? ?? '',
      city: row['city'] as String? ?? '',
      name: row['name'] as String? ?? '',
      // NBA 팀 목록엔 약칭이 없어 팀 코드(LAL)를 쓴다.
      shortName: compactTeamName(
        row['shortName'] as String? ?? row['id'] as String? ?? '',
      ),
      primaryColor: Color(int.parse('FF$hex', radix: 16)),
      // 팀 로고는 사용 허가를 받기 전까지 쓰지 않는다. 화면은 팀색 + 이름 글자로 그린다.
    );
  }
}

/// 리그 데이터를 못 가져왔을 때. 화면에 그대로 보여줄 한국어 메시지를 담는다.
class LeagueDataUnavailableException implements Exception {
  final String message;
  const LeagueDataUnavailableException(this.message);

  @override
  String toString() => message;
}

/// Player 모델에 자리가 없는 선수 정보.
class PlayerExtra {
  final String? headshot;
  final String? height;
  final String? weight;
  final String? college;
  final String? birthDate;

  /// 원본이 주는 포지션 표기(가드/포워드/센터). enum보다 이쪽이 정확하다.
  final String? positionLabel;

  /// 드래프트 정보를 조회했는지. false면 아직 모르는 것이고,
  /// true인데 [draftYear]가 null이면 미지명 선수다.
  final bool draftKnown;
  final int? draftYear;
  final int? draftRound;
  final int? draftPick;

  /// 원본이 알려준 국적. 비어 있는 선수가 많다.
  final String? citizenship;

  /// 출생 국가. 국적과 다를 수 있다(카이리 어빙은 호주 출생).
  final String? birthCountry;

  const PlayerExtra({
    this.headshot,
    this.height,
    this.weight,
    this.college,
    this.birthDate,
    this.positionLabel,
    this.draftKnown = false,
    this.draftYear,
    this.draftRound,
    this.draftPick,
    this.citizenship,
    this.birthCountry,
  });
}
