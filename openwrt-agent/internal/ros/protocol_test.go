package ros

import (
	"bytes"
	"io"
	"net"
	"testing"
	"time"
)

func TestWordLengthRoundTrip(t *testing.T) {
	lengths := []int{0, 1, 127, 128, 16383, 16384, 2097151, 2097152}
	for _, n := range lengths {
		enc, err := EncodeWordLength(n)
		if err != nil {
			t.Fatalf("EncodeWordLength(%d): %v", n, err)
		}
		got, err := ReadWordLength(bytes.NewReader(enc))
		if err != nil {
			t.Fatalf("ReadWordLength(%d): %v", n, err)
		}
		if got != n {
			t.Fatalf("roundtrip mismatch: got %d, want %d", got, n)
		}
	}
}

func TestSentenceAndLegacyMD5LoginFallback(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()

	// Mock a pre-6.43 RouterOS server that rejects inline /login with !trap and requires empty /login MD5 challenge
	const challenge = "0123456789abcdef0123456789abcdef"
	wantResp, err := ComputeLegacyMD5Response("secret123", challenge)
	if err != nil {
		t.Fatal(err)
	}

	go func() {
		conn, err := ln.Accept()
		if err != nil {
			return
		}
		defer conn.Close()

		// 1) Client sends inline /login =name=admin =password=secret123 -> reply !trap + !done
		_, _ = ReadSentence(conn)
		pkt1, _ := EncodeSentence([]string{"!trap", "=message=cannot log in"})
		pkt2, _ := EncodeSentence([]string{"!done"})
		_, _ = conn.Write(append(pkt1, pkt2...))

		// 2) Client retries empty /login -> reply !done =ret=<challenge>
		_, _ = ReadSentence(conn)
		pkt3, _ := EncodeSentence([]string{"!done", "=ret=" + challenge})
		_, _ = conn.Write(pkt3)

		// 3) Client sends /login =name=admin =response=<md5>
		s3, err := ReadSentence(conn)
		if err != nil {
			return
		}
		if s3.Attrs["response"] == wantResp && s3.Attrs["name"] == "admin" {
			okPkt, _ := EncodeSentence([]string{"!done"})
			_, _ = conn.Write(okPkt)
		} else {
			errPkt, _ := EncodeSentence([]string{"!trap", "=message=bad md5"})
			donePkt, _ := EncodeSentence([]string{"!done"})
			_, _ = conn.Write(append(errPkt, donePkt...))
		}

		// 4) Handle /system/identity/print
		_, _ = ReadSentence(conn)
		rePkt, _ := EncodeSentence([]string{"!re", "=name=Mossad-Core-CCR"})
		donePkt, _ := EncodeSentence([]string{"!done"})
		_, _ = conn.Write(append(rePkt, donePkt...))
	}()

	host, portStr, _ := net.SplitHostPort(ln.Addr().String())
	port := int(ParseInt64(portStr, 8728))
	sess, err := Connect(ConnConfig{
		Host:     host,
		Port:     port,
		Username: "admin",
		Password: "secret123",
		Timeout:  3 * time.Second,
	})
	if err != nil {
		t.Fatalf("Connect with legacy pre-6.43 fallback failed: %v", err)
	}
	defer sess.Close()

	rows, err := sess.Command([]string{"/system/identity/print"}, 3*time.Second)
	if err != nil || len(rows) != 1 || rows[0]["name"] != "Mossad-Core-CCR" {
		t.Fatalf("unexpected identity rows: %+v, err=%v", rows, err)
	}
}

func TestParseV7UserCommentAndUptime(t *testing.T) {
	meta := ParseV7UserComment("أحمد ناصر | TEL:01012345678 | LOC:برج المحطة | NOTE:عميل مميز")
	if meta.FullName != "أحمد ناصر" || meta.Phone != "01012345678" || meta.Location != "برج المحطة" || meta.Comment != "عميل مميز" {
		t.Fatalf("unexpected comment meta: %+v", meta)
	}
	if sec := ParseUptimeSeconds("1d2h3m4s"); sec != 86400+7200+180+4 {
		t.Fatalf("unexpected uptime sec: %d", sec)
	}
}

func TestToggleSubscriberPackageAndCloseSessions(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()

	var receivedCommands [][]string
	go func() {
		conn, err := ln.Accept()
		if err != nil {
			return
		}
		defer conn.Close()

		writeReply := func(sentences ...[]string) {
			var out []byte
			for _, s := range sentences {
				b, _ := EncodeSentence(s)
				out = append(out, b...)
			}
			_, _ = conn.Write(out)
		}

		for {
			// Read raw words manually via ReadWordLength to inspect exact command path & attributes
			var words []string
			for {
				n, rErr := ReadWordLength(conn)
				if rErr != nil {
					return
				}
				if n == 0 {
					if len(words) > 0 {
						break
					}
					continue
				}
				buf := make([]byte, n)
				if _, rErr := io.ReadFull(conn, buf); rErr != nil {
					return
				}
				words = append(words, string(buf))
			}
			receivedCommands = append(receivedCommands, words)
			cmd := words[0]
			switch cmd {
			case "/login":
				writeReply([]string{"!done"})
			case "/user-manager/user/print":
				if len(words) > 1 && words[1] == "=count-only=" {
					writeReply([]string{"!done", "=ret=1"})
				} else {
					writeReply([]string{"!re", "=.id=*1", "=name=ahmed.nasser"}, []string{"!done"})
				}
			case "/user-manager/user/set":
				writeReply([]string{"!done"})
			case "/ppp/secret/print":
				writeReply([]string{"!re", "=.id=*A", "=name=ahmed.nasser"}, []string{"!done"})
			case "/ppp/secret/set":
				writeReply([]string{"!done"})
			case "/ip/hotspot/user/print":
				writeReply([]string{"!done"})
			case "/ppp/active/print":
				writeReply([]string{"!re", "=.id=*P1", "=name=ahmed.nasser"}, []string{"!done"})
			case "/ppp/active/remove":
				writeReply([]string{"!done"})
			case "/ip/hotspot/active/print":
				writeReply([]string{"!re", "=.id=*H1", "=user=ahmed.nasser"}, []string{"!done"})
			case "/ip/hotspot/active/remove":
				writeReply([]string{"!done"})
			case "/ip/hotspot/cookie/print":
				writeReply([]string{"!re", "=.id=*C1", "=user=ahmed.nasser"}, []string{"!done"})
			case "/ip/hotspot/cookie/remove":
				writeReply([]string{"!done"})
			case "/user-manager/session/print":
				writeReply([]string{"!re", "=.id=*S1", "=user=ahmed.nasser", "=active=true"}, []string{"!done"})
			case "/user-manager/session/close-session":
				writeReply([]string{"!done"})
			default:
				writeReply([]string{"!done"})
			}
		}
	}()

	host, portStr, _ := net.SplitHostPort(ln.Addr().String())
	sess, err := Connect(ConnConfig{
		Host:     host,
		Port:     int(ParseInt64(portStr, 8728)),
		Username: "admin",
		Password: "pw",
		Timeout:  3 * time.Second,
	})
	if err != nil {
		t.Fatal(err)
	}
	defer sess.Close()

	kicked, err := sess.ToggleSubscriberPackage("v7", "ahmed.nasser", true)
	if err != nil {
		t.Fatalf("ToggleSubscriberPackage(pause=true) failed: %v", err)
	}
	if kicked != 3 {
		t.Fatalf("expected 3 sessions closed (PPP + Hotspot + UM), got %d", kicked)
	}

	kickedResume, err := sess.ToggleSubscriberPackage("v7", "ahmed.nasser", false)
	if err != nil || kickedResume != 0 {
		t.Fatalf("ToggleSubscriberPackage(pause=false) failed: kicked=%d, err=%v", kickedResume, err)
	}
}
