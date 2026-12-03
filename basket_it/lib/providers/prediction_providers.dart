import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../data/models/game.dart';
import '../data/models/league.dart';
import '../data/models/prediction.dart';
import '../data/models/team.dart';
import '../data/repositories/collected_repositories.dart';
import '../data/repositories/prediction_repository.dart';
import 'auth_providers.dart';
import 'game_providers.dart';
import 'repository_providers.dart';

final predictionRepositoryProvider = Provider<PredictionRepository>((ref) {
  return FirestorePredictionRepository();
});

/// 승부예측에서 보고 있는 리그(위쪽 KBL / NBA 스위치). 예측하기·랭킹이 같이 바뀐다.
final predictionLeagueProvider = StateProvider<League>((ref) => League.kbl);

/// 고른 리그의 팀들(카드의 팀색·이름).
final predictionTeamsProvider = FutureProvider<List<Team>>((ref) {
  return switch (ref.watch(predictionLeagueProvider)) {
    League.kbl => ref.watch(teamsProvider.future),
    League.nba => ref.watch(nbaSourceProvider).teams(),
  };
});

/// 승부예측 대상 경기: 오늘부터 7일치. 오늘 경기는 이미 시작/종료됐어도
/// 결과 확인용으로 함께 보여준다. NBA 경기 id는 "nba-"로 시작한다.
final predictionGamesProvider = FutureProvider<List<Game>>((ref) async {
  final repo = switch (ref.watch(predictionLeagueProvider)) {
    League.kbl => ref.watch(gameRepositoryProvider),
    League.nba => CollectedGameRepository(ref.watch(nbaSourceProvider)),
  };
  final now = DateTime.now();
  final today = DateTime(now.year, now.month, now.day);
  // 하루씩 일곱 번 물으면 같은 games.json을 일곱 번 거르고 정렬한다. 한 번에
  // 받아 자른다(양끝 포함이므로 6일을 더한다).
  return repo.getGamesInRange(today, today.add(const Duration(days: 6)));
});

/// 특정 경기의 홈·원정 투표 수(서버 집계).
final gameTallyProvider = StreamProvider.family<({int home, int away}), String>(
  (ref, gameId) {
    return ref.watch(predictionRepositoryProvider).watchTally(gameId);
  },
);

/// 이 경기에 내가 한 투표. 로그인 전이거나 안 했으면 null.
final myVoteProvider = StreamProvider.family<PredictionVote?, String>((
  ref,
  gameId,
) {
  final uid = ref.watch(currentUserProvider)?.uid;
  if (uid == null) return Stream.value(null);
  return ref
      .watch(predictionRepositoryProvider)
      .watchMyVote(gameId: gameId, uid: uid);
});

/// 특정 경기의 실시간 토론 댓글.
final gameCommentsProvider =
    StreamProvider.family<List<PredictionComment>, String>((ref, gameId) {
      return ref.watch(predictionRepositoryProvider).watchComments(gameId);
    });

/// 1분마다 갱신되는 "지금" — 마감 카운트다운 표시용.
final minuteTickProvider = StreamProvider<DateTime>((ref) async* {
  yield DateTime.now();
  yield* Stream.periodic(const Duration(minutes: 1), (_) => DateTime.now());
});

/// 승부예측 랭킹. 서버(updatePredictionLeaderboard)가 30분마다 채점해 둔
/// 문서 하나를 읽는다. 마감(경기 1시간 전) 뒤 투표는 서버가 채점하지 않는다.
final leaderboardProvider = FutureProvider<List<LeaderboardEntry>>((ref) {
  return ref
      .watch(predictionRepositoryProvider)
      .getLeaderboard(ref.watch(predictionLeagueProvider));
});

/// 현재 로그인 사용자(게스트 포함). 로그아웃 상태면 null.
final currentUserProvider = Provider((ref) {
  return ref.watch(authStateProvider).valueOrNull;
});
