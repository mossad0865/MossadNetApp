package ros

import (
	"bytes"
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
