import 'package:joi_mobile/remote_controller.dart';
import 'widget_test.dart' show FakeRemoteController;

typedef RowData = Map<String, dynamic>;
final stamp = DateTime.now().toUtc().toIso8601String();
final sampleGroup = <String, dynamic>{
  'workbenchId': 'g',
  'name': '灵感周刊',
  'partnerIds': ['p', 'q', 's'],
  'updatedAt': stamp,
};
final sampleTask = <String, dynamic>{
  'workbenchId': 'g',
  'goalId': 't',
  'title': '第 07 期 · AI 协作',
  'createdAt': stamp,
  'partnerIds': ['p', 'q', 's'],
};
final sampleLetter = <String, dynamic>{
  'id': 'l',
  'owner': 'g',
  'from': 'r',
  'to': 'g',
  'at': stamp,
  'subject': '活动角标',
  'body': '**角标**需要发布在右上角。',
  'preview': '等横版封面定稿后，再增加活动角标。',
  'phase': 'pending',
  'sourceIds': [],
  'replyIds': [],
  'attachments': [],
};
final sampleView = RemoteViewState(
  connection: RemoteConnectionState.connected,
  supportsHome: true,
  supportsResultHistory: true,
  goals: [
    for (final (id, title, group) in [
      ('t', '第 07 期 · AI 协作', 'g'),
      ('u', '订阅页文案', 'g'),
      ('vote', '读者选题投票', 'r'),
    ])
      RemoteGoalCard.fromJson({
        'goalId': id,
        'title': title,
        'workbench': {'workbenchId': group, 'name': group},
        'status': id == 'vote' ? 'COMPLETED' : 'RUNNING',
        'activeWork': 1,
        'updatedAt': stamp,
        'totalWork': 2,
        'completedWork': 0,
      }),
  ],
);

class MobilePeer extends FakeRemoteController
    implements MobileRemoteController {
  MobilePeer() : super(sampleView);
  RemoteViewState view = sampleView;
  @override
  RemoteViewState get state => view;
  @override
  Set<String> mobileCapabilities = {
    'mobile.chat.v1',
    'mobile.mail.v1',
    'mobile.manage.v1',
    'mobile.upload.v1',
    'mobile.routine.v1',
  };
  @override
  String mobileIdentity = 'pair-A';
  @override
  int mobileGeneration = 1;
  @override
  Future<void> reconnect() async {}
  final calls = <RowData>[];
  final overview = <String, dynamic>{
    'revision': '1',
    'groups': [
      sampleGroup,
      {
        'workbenchId': 'r',
        'name': '读者研究',
        'partnerIds': ['v'],
        'updatedAt': stamp,
      },
    ],
    'goals': [
      sampleTask,
      {
        ...sampleTask,
        'goalId': 'u',
        'title': '订阅页文案',
        'createdAt': '2026-01-01T08:00:00Z',
      },
      {
        ...sampleTask,
        'workbenchId': 'r',
        'goalId': 'vote',
        'title': '读者选题投票',
        'partnerIds': ['v'],
      },
    ],
    'partners': [
      for (final (id, n, k) in [
        ('p', '小墨', 'lime'),
        ('q', '小绘', 'tangerine'),
        ('s', '小播', 'rose'),
        ('v', '小研', 'violet'),
      ])
        {'partnerId': id, 'displayName': n, 'portrait': k, 'starter': k},
    ],
    'scenes': [
      {
        'id': 'weekly',
        'title': '编辑部',
        'example': '每周整理灵感',
        'hint': '从选题到发布',
        'partnerIds': ['p', 'q', 's'],
      },
    ],
    'messages': [
      {
        'createdAt': stamp,
        'input': '就写这个，周五发。',
        'kind': 'dispatched',
        'requestId': 'd',
        'goalId': 't',
        'workbenchId': 'g',
        'title': '第 07 期 · AI 协作',
        'reply': '交给灵感周刊了。',
      },
    ],
    'signals': {'g': 'pending'},
    'reports': [
      {
        'version': 3,
        'goalId': 'vote',
        'summary': '近六成读者想看 AI 协作',
        'resultId': 'r3',
        'completedAt': '2026-01-02T08:00:00Z',
      },
    ],
  };
  final detail = <String, dynamic>{
    'goalId': 't',
    'original': '这期写 AI 协作',
    'task': sampleTask,
    'assignments': [
      for (final (p, n, t) in [('p', '小墨', '撰写协作故事'), ('q', '小绘', '设计周刊封面')])
        {
          'partnerId': p,
          'name': n,
          'workId': 'w$p',
          'agentId': 'a$p',
          'runId': 'run$p',
          'status': 'RUNNING',
          'title': t,
          'latest': ['正在整理素材。'],
          'layer': 1,
          'createdAt': stamp,
          'updatedAt': stamp,
        },
    ],
    'reports': [],
    'continuations': [],
    'letters': [],
    'answers': [],
    'supplements': [],
  };
  final letters = <RowData>[sampleLetter];
  Object? failure;
  @override
  Future<RowData> mobile(
    String operation, [
    Map<String, dynamic> input = const {},
  ]) async {
    calls.add({'op': operation, ...input});
    if (failure != null) throw failure!;
    switch (operation) {
      case 'overview':
        return overview;
      case 'task':
        return {
          ...detail,
          'goalId': input['goalId'],
          'task': (overview['goals'] as List).firstWhere(
            (g) => g['goalId'] == input['goalId'],
            orElse: () => sampleTask,
          ),
        };
      case 'mail.list':
        return {'items': letters};
      case 'mail.get':
        return {
          'letter': letters.firstWhere((l) => l['id'] == input['id']),
          'replies': [],
          'sources': [],
        };
      case 'send':
        return {'kind': 'dispatched', 'goalId': 't', 'workbenchId': 'g'};
      case 'conclusion':
        return {'body': '伙伴的完整结论'};
      case 'upload':
        return {
          'attachmentId': 'uploaded',
          'size': input['total'],
          'offset': input['total'],
        };
      default:
        return {'changed': true};
    }
  }

  @override
  Future<RowData> read(
    String kind, {
    String? goalId,
    String? resultId,
    String? agentId,
    String? cursor,
  }) async {
    calls.add({'op': kind, 'goalId': goalId, 'resultId': resultId});
    if (kind == 'goal.results') {
      return {
        'items': [
          for (final n in [3, 2, 1])
            {
              'resultId': 'r$n',
              'completedAt': '2026-01-0${n}T08:00:00Z',
              'status': 'COMPLETED',
            },
        ],
      };
    }
    if (kind == 'goal.result') {
      return {'goalId': goalId, 'resultId': resultId, 'body': '完整报告 $resultId'};
    }
    if (kind == 'goal.artifacts') return {'items': []};
    return super.read(
      kind,
      goalId: goalId,
      resultId: resultId,
      agentId: agentId,
      cursor: cursor,
    );
  }

  void signal(RemoteConnectionState connection) =>
      updateView(sampleView.copyWith(connection: connection));

  void updateView(RemoteViewState next) {
    view = next;
    notifyListeners();
  }
}
