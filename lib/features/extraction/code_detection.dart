/// Deterministic, on-device lexical/structural heuristics for recognizing code
/// blocks and inline code in reflowed PDF paragraphs.
///
/// pdfrx text fragments do not expose font-family names, so classification
/// relies only on text evidence plus line layout hints (indentation/aligned
/// columns). Thresholds are intentionally conservative so ordinary prose,
/// hyphenated words, acronyms, URLs and plain numbers are not wrapped.
class CodeLineInfo {
  const CodeLineInfo({required this.text, this.indented = false});

  final String text;
  final bool indented;
}

class CodeDetection {
  const CodeDetection._();

  static const Set<String> proseStopwords = {
    'the',
    'a',
    'an',
    'of',
    'to',
    'in',
    'and',
    'or',
    'is',
    'are',
    'was',
    'were',
    'be',
    'been',
    'being',
    'that',
    'this',
    'these',
    'those',
    'with',
    'for',
    'on',
    'as',
    'by',
    'it',
    'its',
    'at',
    'from',
    'but',
    'not',
    'have',
    'has',
    'had',
    'will',
    'would',
    'can',
    'could',
    'should',
    'we',
    'you',
    'they',
    'he',
    'she',
    'i',
    'their',
    'our',
    'your',
    'there',
    'which',
    'when',
    'then',
    'than',
    'so',
    'very',
    'also',
    'into',
    'about',
    'more',
    'most',
    'such',
    'over',
    'per',
    'each',
    'any',
    'all',
    'some',
    'no',
    'do',
    'does',
    'did',
    'how',
    'what',
    'who',
    'why',
    'where',
    'use',
    'using',
    'used',
    'example',
    'note',
    'see',
    'following',
    'below',
    'above',
  };

  static const Set<String> _knownFunctions = {
    'print',
    'len',
    'range',
    'str',
    'int',
    'float',
    'list',
    'dict',
    'set',
    'tuple',
    'open',
    'type',
    'isinstance',
    'bool',
    'sum',
    'min',
    'max',
    'sorted',
    'enumerate',
    'zip',
    'map',
    'filter',
    'input',
    'format',
    'repr',
    'super',
    'main',
    'log',
    'console',
    'require',
    'append',
    'join',
    'split',
    'replace',
    'strip',
    'lower',
    'upper',
    'keys',
    'values',
    'items',
    'get',
  };

  static final RegExp _commandStartPattern = RegExp(
    r'(?<![A-Za-z0-9_/-])(?:git|pip3?|npm|npx|yarn|pnpm|python3?|node|deno|bun|flutter|dart|docker|kubectl|curl|wget|cd|ls|cat|mkdir|rmdir|rm|cp|mv|chmod|brew|apt-get|apt|cargo|go|make|cmake|gradle|mvn|java|javac|ssh|scp|rsync|tar|zip|unzip|grep|sed|awk|find)\b',
  );

  static const Map<String, Set<String>> _commandSubcommands = {
    'git': {
      'status',
      'log',
      'diff',
      'show',
      'branch',
      'checkout',
      'switch',
      'commit',
      'push',
      'pull',
      'fetch',
      'clone',
      'add',
      'restore',
      'reset',
      'rebase',
      'merge',
      'stash',
      'tag',
      'remote',
      'init',
      'config',
    },
    'pip': {'install', 'uninstall', 'freeze', 'list', 'show', 'search'},
    'pip3': {'install', 'uninstall', 'freeze', 'list', 'show', 'search'},
    'npm': {
      'install',
      'run',
      'test',
      'start',
      'build',
      'ci',
      'publish',
      'init',
      'uninstall',
      'update',
      'list',
    },
    'npx': {'create', 'run', 'install'},
    'yarn': {'install', 'run', 'build', 'test', 'add', 'dev'},
    'pnpm': {'install', 'run', 'build', 'test', 'add'},
    'docker': {
      'run',
      'build',
      'pull',
      'push',
      'ps',
      'exec',
      'compose',
      'images',
      'rm',
      'stop',
      'start',
      'logs',
    },
    'flutter': {'run', 'build', 'test', 'pub', 'get', 'analyze', 'doctor'},
    'dart': {'run', 'test', 'analyze', 'format', 'compile', 'pub'},
    'brew': {'install', 'upgrade', 'list', 'search', 'info', 'tap'},
    'apt': {'install', 'update', 'upgrade', 'remove', 'search'},
    'apt-get': {'install', 'update', 'upgrade', 'remove', 'search'},
    'cargo': {'build', 'run', 'test', 'check', 'new', 'add'},
    'go': {'build', 'run', 'test', 'get', 'mod', 'fmt', 'vet'},
    'kubectl': {'get', 'apply', 'delete', 'describe', 'logs', 'create'},
  };

  static const Set<String> _plainCommands = {
    'python',
    'python2',
    'python3',
    'node',
    'deno',
    'bun',
    'curl',
    'wget',
    'cd',
    'ls',
    'cat',
    'mkdir',
    'rmdir',
    'rm',
    'cp',
    'mv',
    'chmod',
    'make',
    'cmake',
    'gradle',
    'mvn',
    'java',
    'javac',
    'ssh',
    'scp',
    'rsync',
    'tar',
    'zip',
    'unzip',
    'grep',
    'sed',
    'awk',
    'find',
    'echo',
    'export',
    'source',
    'sudo',
    'sh',
    'bash',
  };

  static final RegExp _defPattern = RegExp(
    r'^(?:async\s+)?def\s+[A-Za-z_]\w*\s*\([^)]*\)\s*(?:->\s*[^:#]+)?:\s*(?:#.*)?$',
  );
  static final RegExp _classPattern = RegExp(
    r'^class\s+[A-Za-z_]\w*\s*(?:\([^)]*\))?\s*:\s*(?:#.*)?$',
  );
  static final RegExp _importPattern = RegExp(
    r'^import\s+[A-Za-z_][\w.]*(?:\s+as\s+[A-Za-z_]\w*)?(?:\s*,\s*[A-Za-z_][\w.]*(?:\s+as\s+[A-Za-z_]\w*)?)*\s*$',
  );
  static final RegExp _fromImportPattern = RegExp(
    r'^from\s+[\w.]+\s+import\s+[A-Za-z_*][\w*]*(?:\s+as\s+[A-Za-z_]\w*)?(?:\s*,\s*[A-Za-z_*][\w*]*(?:\s+as\s+[A-Za-z_]\w*)?)*\s*$',
  );
  static final RegExp _decoratorPattern = RegExp(
    r'^@[A-Za-z_][\w.]*(?:\([^)]*\))?\s*$',
  );
  static final RegExp _simpleBlockKeywordPattern = RegExp(
    r'^(?:else|try|finally)\s*:\s*(?:#.*)?$',
  );
  static final RegExp _preprocessorPattern = RegExp(
    r'^#(?:include|define|ifn?def|endif|else|elif|pragma|undef|error)\b',
  );
  static final RegExp _braceKeywordPattern = RegExp(
    r'^(?:if|else\s+if|elif|for|while|switch|catch|function|class|struct|interface|namespace)\b[^;{}]*\{\s*$',
  );
  static final RegExp _forInPattern = RegExp(
    r'^(?:async\s+)?for\s+[A-Za-z_]\w*(?:\s*,\s*[A-Za-z_]\w*)?\s+in\s+[A-Za-z_][\w.\[\]]*\s*:\s*(?:#.*)?$',
  );
  static final RegExp _controlPattern = RegExp(
    r'^(?:if|elif|while|with|except)\b(.+):\s*(?:#.*)?$',
  );
  static final RegExp _returnPattern = RegExp(r'^return(?:\s.*)?$');
  static final RegExp _simpleStatementPattern = RegExp(
    r'^(?:pass|break|continue|raise|yield)(?:\s+.*)?$',
  );
  static final RegExp _shellPromptPattern = RegExp(r'^\$\s+\S');
  static final RegExp _commentPattern = RegExp(r'^(?:#(?:!|\s|$)|//|/\*|\*/)');
  static final RegExp _assignmentPattern = RegExp(
    r'^[A-Za-z_][\w.\[\]]*\s*(?::\s*[A-Za-z_][\w\[\], .]*)?=(?!=)\s*\S',
  );
  static final RegExp _jsDeclarationPattern = RegExp(
    r'^(?:const|let|var|final|static|val|auto)\s+[A-Za-z_]\w*\s*(?::\s*[A-Za-z_][\w\[\], .<>]*)?=\s*\S',
  );
  static final RegExp _augmentedAssignmentPattern = RegExp(
    r'^[A-Za-z_][\w.\[\]]*\s*(?:[-+*/%]=|:=)\s*\S',
  );
  static final RegExp _callStatementPattern = RegExp(
    r'^([A-Za-z_][\w.]*)\s*\(([^()]*)\)\s*(?:[;:])?\s*$',
  );
  static final RegExp _braceOnlyPattern = RegExp(r'^[}\]\)]+[;,)]*$');
  static final RegExp _codeTerminatorPattern = RegExp(
    r'^(?:.*[\{;]|\}\s*\)?;?|\{\s*)$',
  );
  static final RegExp _jsonLikePattern = RegExp(r'^(?:\{.*\}|\[.*\])\s*[,;]?$');
  static final RegExp _yamlLikePattern = RegExp(
    r'^[A-Za-z_][\w.-]*\s*:\s*[^\s].*$',
  );
  static final RegExp _operatorChars = RegExp(r'[=+\-*/%<>!&|\[\]{}();:]');

  static List<String> _wordTokens(String text) =>
      RegExp(r"[A-Za-z]+(?:'[A-Za-z]+)?")
          .allMatches(text)
          .map((m) => m.group(0)!.toLowerCase())
          .toList(growable: false);

  static double _stopwordRatio(String text) {
    final tokens = _wordTokens(text);
    if (tokens.isEmpty) return 0;
    var hits = 0;
    for (final token in tokens) {
      if (proseStopwords.contains(token)) hits++;
    }
    return hits / tokens.length;
  }

  static bool isCommentLine(String text) {
    final trimmed = text.trim();
    if (_preprocessorPattern.hasMatch(trimmed)) return false;
    return _commentPattern.hasMatch(trimmed);
  }

  static bool _looksLikeProseSentence(String trimmed) {
    if (trimmed.length < 24) return false;
    final endsSentence = RegExp(r'''[.!?]["')\]]?$''').hasMatch(trimmed);
    if (!endsSentence) return false;
    final tokens = _wordTokens(trimmed);
    if (tokens.length < 4) return false;
    return _stopwordRatio(trimmed) >= 0.2;
  }

  static bool _looksLikeCodeExpression(String expression) {
    final trimmed = expression.trim();
    if (trimmed.isEmpty) return false;
    if (trimmed.contains(',') && _stopwordRatio(trimmed) >= 0.3) return false;
    if (RegExp(r'[=<>!+\-*/%\(\)\[\]{}._0-9]').hasMatch(trimmed)) {
      return _stopwordRatio(trimmed) <= 0.34;
    }
    return false;
  }

  static bool _looksLikeCall(String callee, String args) {
    if (proseStopwords.contains(callee.toLowerCase())) return false;
    if (_knownFunctions.contains(callee)) return true;
    if (callee.contains('.') || callee.contains('::')) return true;
    final trimmedArgs = args.trim();
    if (trimmedArgs.isEmpty) {
      // Bare `foo()` only reads as code for underscored callees; plain prose
      // references stay calm.
      return callee.contains('_');
    }
    // Arguments with quotes, digits, underscores, operators or punctuation read
    // as code rather than parenthetical prose.
    if (RegExp(r'''["'_=+\-*/<>\[\]{}:0-9,.()]''').hasMatch(trimmedArgs)) {
      return _stopwordRatio(trimmedArgs) < 0.34;
    }
    return false;
  }

  /// Whether a call expression carries enough code punctuation/argument
  /// evidence to be styled inside prose. Dotted paths and known functions are
  /// retained; plain `compute_value(items)` inside a sentence is not.
  static bool _callHasCodeEvidence(String callee, String args) {
    final trimmedArgs = args.trim();
    if (callee.contains('.') || callee.contains('::')) return true;
    if (_knownFunctions.contains(callee)) return true;
    if (trimmedArgs.isEmpty) return false;
    return RegExp(r'''["'_=+\-*/<>\[\]{}:0-9,.()]''').hasMatch(trimmedArgs);
  }

  /// Heuristic score for one visual line being source code. Higher means more
  /// decisive evidence. A line is classified as code-like at score >= 2.0.
  static double lineScore(String text, {bool indented = false}) {
    final trimmed = text.trim();
    if (trimmed.isEmpty) return 0;
    final effectivelyIndented = indented || RegExp(r'^\s{2,}').hasMatch(text);
    final stopRatio = _stopwordRatio(trimmed);
    var score = 0.0;
    var strong = false;

    if (_defPattern.hasMatch(trimmed) ||
        _classPattern.hasMatch(trimmed) ||
        _importPattern.hasMatch(trimmed) ||
        _fromImportPattern.hasMatch(trimmed) ||
        _decoratorPattern.hasMatch(trimmed) ||
        _simpleBlockKeywordPattern.hasMatch(trimmed) ||
        _forInPattern.hasMatch(trimmed) ||
        _preprocessorPattern.hasMatch(trimmed)) {
      score += 3.5;
      strong = true;
    } else if (_braceKeywordPattern.hasMatch(trimmed)) {
      score += 3.0;
      strong = true;
    } else {
      final control = _controlPattern.firstMatch(trimmed);
      if (control != null) {
        final body = control.group(1)!;
        if (trimmed.startsWith('if') ||
            trimmed.startsWith('elif') ||
            trimmed.startsWith('while') ||
            trimmed.startsWith('with') ||
            trimmed.startsWith('except')) {
          if (_looksLikeCodeExpression(body) ||
              RegExp(r'^[A-Za-z_]\w*(?:\s+as\s+[A-Za-z_]\w*)?$')
                  .hasMatch(body.trim())) {
            score += 3.0;
            strong = true;
          }
        }
      }
    }

    if (_returnPattern.hasMatch(trimmed)) {
      if (trimmed == 'return' ||
          (stopRatio <= 0.34 && !RegExp(r'[.!?]$').hasMatch(trimmed))) {
        score += 2.6;
        strong = true;
      }
    }
    if (_simpleStatementPattern.hasMatch(trimmed)) {
      score += 2.2;
      strong = true;
    }
    if (_shellPromptPattern.hasMatch(trimmed)) {
      score += 3.5;
      strong = true;
    } else if (_looksLikeShellCommand(trimmed)) {
      score += 3.0;
      strong = true;
    }

    final comment = _commentPattern.hasMatch(trimmed);
    if (comment) {
      // Comment lines support a nearby code block but are not strong enough
      // to form a block on their own.
      score += 1.6;
    }

    if (_assignmentPattern.hasMatch(trimmed) ||
        _jsDeclarationPattern.hasMatch(trimmed) ||
        _augmentedAssignmentPattern.hasMatch(trimmed)) {
      if (stopRatio <= 0.34 &&
          !RegExp(r'''[.!?]["')\]]?$''').hasMatch(trimmed)) {
        score += 2.4;
      }
    } else {
      final call = _callStatementPattern.firstMatch(trimmed);
      if (call != null && _looksLikeCall(call.group(1)!, call.group(2)!)) {
        score += 1.9;
      }
    }

    if (_braceOnlyPattern.hasMatch(trimmed) ||
        _codeTerminatorPattern.hasMatch(trimmed)) {
      score += 1.2;
    }
    if (_jsonLikePattern.hasMatch(trimmed) ||
        _yamlLikePattern.hasMatch(trimmed)) {
      if (stopRatio <= 0.3 &&
          !RegExp(r'''[.!?]["')\]]?$''').hasMatch(trimmed)) {
        score += 2.4;
      }
    }
    final nonSpace = trimmed.replaceAll(RegExp(r'\s+'), '');
    if (nonSpace.isNotEmpty) {
      final operatorCount = _operatorChars.allMatches(nonSpace).length;
      if (nonSpace.length >= 4 &&
          operatorCount >= 2 &&
          operatorCount / nonSpace.length >= 0.16) {
        score += 0.9;
      }
    }
    if (effectivelyIndented) score += 1.0;

    if (!strong && !comment) {
      if (_looksLikeProseSentence(trimmed)) score -= 2.6;
      if (stopRatio >= 0.34) score -= 1.8;
      if (trimmed.length > 150) score -= 1.0;
    }
    return score;
  }

  static bool isLikelyCodeLine(String text, {bool indented = false}) {
    return lineScore(text, indented: indented) >= 2.0;
  }

  static bool _looksLikeShellCommand(String trimmed) {
    if (trimmed.contains('|') && trimmed.split(' ').length > 8) return false;
    final parts = trimmed.split(RegExp(r'\s+'));
    if (parts.length < 2 || parts.length > 7) return false;
    final command = parts.first;
    final subcommands = _commandSubcommands[command];
    if (subcommands == null && !_plainCommands.contains(command)) return false;
    // Sentence punctuation or prose stopwords after the command indicate
    // ordinary prose rather than a short shell command.
    for (final part in parts.skip(1)) {
      final cleaned = part.toLowerCase().replaceAll(RegExp(r'[^a-z]'), '');
      if (proseStopwords.contains(cleaned)) return false;
    }
    if (RegExp(r'[.!?]$').hasMatch(trimmed)) return false;
    final firstArg = parts[1];
    if (firstArg.startsWith('-') && firstArg.length > 1) return true;
    if (subcommands != null && subcommands.contains(firstArg)) return true;
    if (RegExp(r'[/.=_:\d]').hasMatch(firstArg)) return true;
    return false;
  }

  /// Whether the collected contiguous lines form a code block under
  /// conservative thresholds.
  static bool isLikelyCodeBlock(List<CodeLineInfo> lines) {
    if (lines.isEmpty) return false;
    var nonCommentCodeLines = 0;
    var evidence = 0.0;
    var maxScore = 0.0;
    var proseLines = 0;
    for (final line in lines) {
      final trimmed = line.text.trim();
      if (trimmed.isEmpty) continue;
      final score = lineScore(line.text, indented: line.indented);
      if (score > maxScore) maxScore = score;
      if (!isCommentLine(trimmed) && score >= 2.0) {
        nonCommentCodeLines++;
        evidence += score;
      }
      if (_looksLikeProseSentence(trimmed)) proseLines++;
    }
    if (lines.length == 1) {
      return maxScore >= 3.5 &&
          nonCommentCodeLines == 1 &&
          proseLines == 0 &&
          !_looksLikeProseSentence(lines.single.text.trim());
    }
    if (lines.length < 2 || nonCommentCodeLines == 0) return false;
    if (proseLines * 2 > lines.length) return false;
    if (nonCommentCodeLines == 1 && evidence < 3.5) return false;
    return evidence >= 4.0 || nonCommentCodeLines >= 2;
  }

  /// Whether a code block at the bottom of a page clearly continues in a code
  /// block at the top of the next page.
  static bool codeBlocksContinueAcrossPages({
    required String previousText,
    required String nextText,
    required bool alignedLeft,
  }) {
    if (!alignedLeft) return false;
    final prevLines = previousText.split('\n');
    final nextLines = nextText.split('\n');
    if (prevLines.isEmpty || nextLines.isEmpty) return false;
    final prevLast = prevLines.last;
    final nextFirst = nextLines.first;
    final prevTrimmed = prevLast.trimRight();
    final nextTrimmed = nextFirst.trim();
    if (prevTrimmed.isEmpty || nextTrimmed.isEmpty) return false;
    final prevIndented = RegExp(r'^\s+').hasMatch(prevLast);
    final nextIndented = RegExp(r'^\s+').hasMatch(nextFirst);
    if (prevIndented || nextIndented) return true;
    final lastChar = prevTrimmed[prevTrimmed.length - 1];
    if (const {':', ',', '\\', '(', '[', '{'}.contains(lastChar)) return true;
    if (RegExp(r'^(?:\]|\)|\}|else\b|elif\b|except\b|finally\b|\.)')
        .hasMatch(nextFirst)) {
      return true;
    }
    return false;
  }

  static bool _isWordChar(int codeUnit) {
    return (codeUnit >= 0x30 && codeUnit <= 0x39) ||
        (codeUnit >= 0x41 && codeUnit <= 0x5A) ||
        (codeUnit >= 0x61 && codeUnit <= 0x7A) ||
        codeUnit == 0x5F;
  }

  static bool _boundary(String text, int start, int end) {
    if (start > 0 && _isWordChar(text.codeUnitAt(start - 1))) return false;
    if (end < text.length && _isWordChar(text.codeUnitAt(end))) return false;
    return true;
  }

  static bool _insideRange(
    int start,
    int end,
    List<({int start, int end})> ranges,
  ) {
    for (final range in ranges) {
      if (start >= range.start && end <= range.end) return true;
      if (start < range.end && end > range.start) return true;
    }
    return false;
  }

  /// Finds inline code spans inside ordinary prose. Offsets are relative to
  /// [text] and never alter the stored paragraph text.
  static List<({int start, int end})> findInlineCodeRuns(String text) {
    if (text.trim().isEmpty) return const [];
    final runs = <({int start, int end})>[];
    final blocked = <({int start, int end})>[];

    // Email-like spans are never inline code; URLs are treated as code-like
    // links below (monospace, no background chip).
    for (final match in RegExp(
      r'[\w.+-]+@[\w-]+\.[\w.-]+',
      caseSensitive: false,
    ).allMatches(text)) {
      blocked.add((start: match.start, end: match.end));
    }

    // Backtick-marked spans.
    for (final match in RegExp(r'`([^`\n]+)`').allMatches(text)) {
      final start = match.start + 1;
      final end = match.end - 1;
      if (end > start && !_insideRange(start, end, blocked)) {
        runs.add((start: start, end: end));
      }
    }

    void addMatch(Match match, {bool validateBoundary = true}) {
      var start = match.start;
      var end = match.end;
      if (validateBoundary) {
        if (!_boundary(text, start, end)) return;
      }
      if (end <= start) return;
      if (_insideRange(start, end, blocked)) return;
      runs.add((start: start, end: end));
    }

    // Scoped names such as std::vector or Foo::bar.
    for (final match in RegExp(
      r'\b[A-Za-z_]\w*(?:::[A-Za-z_~]\w*)+(?:\([^()\n]*\))?',
    ).allMatches(text)) {
      addMatch(match);
    }

    // Dotted names such as self.value, os.path.join or sys.argv.
    for (final match in RegExp(
      r'\b[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)+\b',
    ).allMatches(text)) {
      final token = match.group(0)!;
      final parts = token.split('.');
      final allSingleLetter = parts.every((p) => p.length == 1);
      final acronymOnly = parts.every(
        (p) => p.length == 1 || RegExp(r'^[A-Z]+$').hasMatch(p),
      );
      if (allSingleLetter || acronymOnly) continue;
      if (parts.every((p) => p.length <= 2 && p == p.toUpperCase())) continue;
      addMatch(match);
    }

    // Function/method calls with parentheses: only when the arguments carry
    // real code evidence ("...", digits, operators, punctuation). Plain
    // `compute_value(items)` or `camelCase(x)` in prose stays calm.
    for (final match in RegExp(
      r'\b([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)\(([^()\n]{0,80})\)',
    ).allMatches(text)) {
      final callee = match.group(1)!;
      final args = match.group(2)!;
      if (!_looksLikeCall(callee, args)) continue;
      if (!_callHasCodeEvidence(callee, args)) continue;
      addMatch(match);
    }

    // Bare snake_case/camelCase identifiers are deliberately NOT code-marked
    // inside continuous prose: `total_count` or `userName` alone reads as a
    // normal noun and should not fragment sentences with chips.

    // URLs are genuine links (styled as calm monospace, never a chip). Mark
    // them first so path/filename heuristics do not fragment the URL.
    for (final match in RegExp(
      r'(?:https?://|www\.)\S+',
      caseSensitive: false,
    ).allMatches(text)) {
      var end = match.end;
      while (end > match.start &&
          RegExp(r"""[.,;:!?)\]}'"]""").hasMatch(text[end - 1])) {
        end--;
      }
      if (end > match.start) {
        runs.add((start: match.start, end: end));
      }
      blocked.add((start: match.start, end: match.end));
    }

    // File paths and filename-with-extension tokens (genuine paths/filenames).
    for (final match in RegExp(
      r'''(?<![\w/.-])(?:\.{0,2}/)?(?:[\w.-]+/)+[\w.-]+|(?<![\w.])[\w-]+\.(?:dart|py|js|ts|tsx|jsx|json|yaml|yml|toml|md|txt|pdf|html|css|xml|sh|zsh|bash|java|kt|kts|go|rs|cpp|hpp|rb|php|sql|env|ini|cfg|conf|lock|gradle|swift|m|mm)\b|[A-Za-z]:\\[^\s]+''',
    ).allMatches(text)) {
      addMatch(match);
    }

    // Short assignments/comparisons such as x = 5 or value == 0.
    for (final match in RegExp(
      r'(?<![A-Za-z0-9_/.-])[A-Za-z_][\w.]*\s*(?:==|!=|<=|>=|\+=|-=|\*=|/=|:=|=|<|>)\s*[A-Za-z0-9_][\w.]*',
    ).allMatches(text)) {
      final token = match.group(0)!;
      if (RegExp(r'\s[-<>]=?\s').hasMatch(token)) continue;
      addMatch(match, validateBoundary: false);
    }

    // Short shell commands with subcommands, flags or script paths.
    for (final match in _commandStartPattern.allMatches(text)) {
      final command = match.group(0)!;
      final subcommands = _commandSubcommands[command];
      final args = <({int end})>[];
      var cursor = match.end;
      while (args.length < 5 && cursor < text.length) {
        if (!_isWhitespaceCodeUnit(text.codeUnitAt(cursor))) break;
        while (cursor < text.length &&
            _isWhitespaceCodeUnit(text.codeUnitAt(cursor))) {
          cursor++;
        }
        if (cursor >= text.length) break;
        final tokenStart = cursor;
        while (cursor < text.length &&
            !_isWhitespaceCodeUnit(text.codeUnitAt(cursor))) {
          cursor++;
        }
        final rawToken = text.substring(tokenStart, cursor);
        final token = rawToken.replaceFirst(RegExp(r'[.!?,;:]+$'), '');
        if (token.isEmpty) break;
        if (!RegExp(r'^(?:--?[A-Za-z][\w-]*(?:=\S+)?|[A-Za-z_][\w./:=-]*|\d+)$')
            .hasMatch(token)) {
          break;
        }
        final lowerWord = token.toLowerCase().replaceAll(RegExp(r'[^a-z]'), '');
        if (proseStopwords.contains(lowerWord)) break;
        if (args.isEmpty) {
          final validFirstArg =
              (token.startsWith('-') && token.length > 1) ||
              (subcommands != null &&
                  subcommands.contains(token.toLowerCase())) ||
              RegExp(r'[/.=_:\d]').hasMatch(token);
          if (!validFirstArg) break;
        }
        final trailing = rawToken.length - token.length;
        args.add((end: cursor - trailing));
        if (trailing > 0) break;
      }
      if (args.isEmpty) continue;
      final start = match.start;
      final end = args.last.end;
      if (_insideRange(start, end, blocked)) continue;
      // Do not wrap a command that is the tail of a hyphenated word.
      if (start > 0 && text.codeUnitAt(start - 1) == 0x2D) continue;
      runs.add((start: start, end: end));
    }

    if (runs.isEmpty) return const [];
    runs.sort((a, b) {
      final byStart = a.start.compareTo(b.start);
      if (byStart != 0) return byStart;
      return b.end.compareTo(a.end);
    });
    final merged = <({int start, int end})>[];
    for (final run in runs) {
      if (merged.isNotEmpty && run.start < merged.last.end) {
        final last = merged.removeLast();
        merged.add((
          start: last.start,
          end: run.end > last.end ? run.end : last.end,
        ));
      } else {
        merged.add(run);
      }
    }
    return merged;
  }

  static bool _isWhitespaceCodeUnit(int codeUnit) {
    return codeUnit == 0x20 ||
        codeUnit == 0x09 ||
        codeUnit == 0x0A ||
        codeUnit == 0x0D;
  }
}
