#!/bin/sh
# limit-process-tree.sh [--release [--kill-after=5s]] SECONDS COMMAND [ARGS...]
# --release-runner -- COMMAND [ARGS...] forwards signals without a whole-release deadline.
set -eu
exec /usr/bin/perl -e '
  use strict;
  use warnings;
  use POSIX qw(setsid sigprocmask SIG_BLOCK SIG_SETMASK SIGHUP SIGINT SIGTERM);
  use IO::Select;
  use Errno qw(EINTR);

  my $runner = @ARGV && $ARGV[0] eq "--release-runner";
  my $release = @ARGV && $ARGV[0] eq "--release";
  shift @ARGV if $runner || $release;
  shift @ARGV if $runner && @ARGV && $ARGV[0] eq "--";
  my $grace = 0.2;
  if ($release && @ARGV && $ARGV[0] eq "--kill-after=5s") {
    shift @ARGV;
    $grace = 5;
  }
  my $seconds = $runner ? 0 : shift @ARGV;
  if (!$runner && (!defined($seconds) || $seconds !~ /\A[0-9]+\z/ || $seconds < 1 || $seconds > ($release ? 7200 : 3600))) {
    print STDERR "limit-process-tree: invalid bounded timeout\n"; exit 2;
  }
  @ARGV or die "limit-process-tree: missing command\n";

  sub reap {
    my ($pid) = @_;
    my $done;
    do { $done = waitpid($pid, 0) } while ($done < 0 && $! == EINTR);
    return $done == $pid ? $? : (127 << 8);
  }
  sub receive {
    my ($fh, $len) = @_;
    my $buf = "";
    while (length($buf) < $len) {
      my $n = sysread($fh, $buf, $len - length($buf), length($buf));
      next if !defined($n) && $! == EINTR;
      return undef unless $n;
    }
    return $buf;
  }

  # No signal may target a half-created group. The keeper owns its PGID until
  # the outer process has the command status and is finished signaling it.
  my $mask = POSIX::SigSet->new(SIGHUP, SIGINT, SIGTERM);
  my $old = POSIX::SigSet->new;
  defined(sigprocmask(SIG_BLOCK, $mask, $old)) or die "limit-process-tree: signal mask failed\n";
  pipe(my $gate, my $launch) or die "limit-process-tree: pipe failed\n";
  pipe(my $report, my $send) or die "limit-process-tree: pipe failed\n";
  my $keeper = fork();
  defined $keeper or die "limit-process-tree: fork failed\n";
  if (!$keeper) {
    close $launch; close $report;
    defined(setsid()) or POSIX::_exit(127);
    my $cmd = fork();
    defined $cmd or POSIX::_exit(127);
    if (!$cmd) {
      close $send;
      $SIG{HUP} = $SIG{INT} = $SIG{TERM} = "DEFAULT";
      POSIX::_exit(127) unless (receive($gate, 1) // "") eq "G";
      close $gate;
      defined(sigprocmask(SIG_SETMASK, $old)) or POSIX::_exit(127);
      delete $ENV{LIMIT_PGID_FILE} if $release || $runner;
      no warnings "exec";
      exec { $ARGV[0] } @ARGV or POSIX::_exit(127);
    }
    $SIG{HUP} = $SIG{INT} = $SIG{TERM} = "IGNORE";
    defined(sigprocmask(SIG_SETMASK, $old)) or POSIX::_exit(127);
    syswrite($send, "R") or POSIX::_exit(127);
    my $status = reap($cmd);
    syswrite($send, pack("N", $status));
    close $send;
    # The command consumed the launch byte before it could exit normally.
    # The parent closes the gate to release us only after its group sweep.
    receive($gate, 1);
    POSIX::_exit(0);
  }
  close $gate; close $send;
  if ((receive($report, 1) // "") ne "R") {
    close $launch; reap($keeper); exit 127;
  }

  # Signals wake the supervisor, never depend on an output reader, and cannot
  # get lost between checking a flag and entering select.
  pipe(my $wake, my $notify) or die "limit-process-tree: pipe failed\n";
  my $cause = 0;
  for my $pair ([HUP => 129], [INT => 130], [TERM => 143], [ALRM => 124]) {
    my ($sig, $code) = @$pair;
    $SIG{$sig} = sub { unless ($cause) { $cause = $code; syswrite($notify, "X"); } };
  }
  # Only this writer ignores EPIPE; it is not inherited by the command.
  $SIG{PIPE} = "IGNORE";
  if (!$release && !$runner && length($ENV{LIMIT_PGID_FILE} // "")) {
    my $ok = open(my $out, ">", $ENV{LIMIT_PGID_FILE});
    unless ($ok && print($out "$keeper\n") && close($out)) {
      close $launch; reap($keeper); print STDERR "limit-process-tree: cannot publish process group\n"; exit 2;
    }
  }
  alarm($seconds) unless $runner;
  defined(sigprocmask(SIG_SETMASK, $old)) or die "limit-process-tree: signal mask failed\n";
  syswrite($launch, "G");
  my $set = IO::Select->new($report, $wake);
  my $result;
  my $forwarded = 0;
  for (;;) {
    if ($cause && !$forwarded) {
      $forwarded = 1;
      alarm(0);
      kill($cause == 129 ? "HUP" : $cause == 130 ? "INT" : "TERM", -$keeper);
      if (!$runner) {
        select(undef, undef, undef, $grace);
        last;
      }
      # The Bash runner owns keychain cleanup. Do not kill it on a timer.
      $set->remove($wake);
    }
    my @ready = $set->can_read();
    next unless grep { fileno($_) == fileno($report) } @ready;
    $result = receive($report, 4);
    last;
  }
  alarm(0);
  # The actual command has reported status or we are enforcing its deadline.
  # No group signal occurs after the keeper is released/reaped.
  if ($runner) {
    # Only now has Bash exited, including its keychain/EXIT cleanup. Give its
    # remaining helpers time to cancel their own groups, then remove same-PGID
    # survivors even when they ignored TERM. The keeper still pins the PGID.
    kill("TERM", -$keeper);
    select(undef, undef, undef, 0.5);
  }
  kill("KILL", -$keeper);
  close $launch;
  reap($keeper);
  if ($cause) {
    print STDERR "limit-process-tree: timed out after $seconds seconds\n" if $cause == 124 && !$release;
    exit $cause;
  }
  exit 127 unless defined $result;
  my $status = unpack("N", $result);
  exit(($status & 127) ? 128 + ($status & 127) : $status >> 8);
' -- "$@"
