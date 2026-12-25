package ros

import (
	"crypto/md5"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"regexp"
	"strconv"
	"strings"
)

// Sentence represents one RouterOS Binary API reply sentence (!re, !done, !trap, !fatal).
type Sentence struct {
	Type  string
	Attrs map[string]string
}

// EncodeWordLength encodes word byte length per MikroTik RouterOS API specification.
func EncodeWordLength(n int) ([]byte, error) {
	if n < 0 {
		return nil, errors.New("negative word length")
	}
	if n < 0x80 {
		return []byte{byte(n)}, nil
	}
	if n < 0x4000 {
		v := uint16(n) | 0x8000
		return []byte{byte(v >> 8), byte(v)}, nil
	}
	if n < 0x200000 {
		v := uint32(n) | 0xc00000
		return []byte{byte(v >> 16), byte(v >> 8), byte(v)}, nil
	}
	if n < 0x10000000 {
		v := uint32(n) | 0xe0000000
		return []byte{byte(v >> 24), byte(v >> 16), byte(v >> 8), byte(v)}, nil
	}
	buf := make([]byte, 5)
	buf[0] = 0xf0
	binary.BigEndian.PutUint32(buf[1:], uint32(n))
	return buf, nil
}

// EncodeSentence encodes a slice of RouterOS API words terminated by a 0x00 empty word.
func EncodeSentence(words []string) ([]byte, error) {
	var out []byte
	for _, w := range words {
		wb := []byte(w)
		lb, err := EncodeWordLength(len(wb))
		if err != nil {
			return nil, err
		}
		out = append(out, lb...)
		out = append(out, wb...)
	}
	out = append(out, 0x00)
	return out, nil
}

// ReadWordLength reads a 1..5 byte RouterOS word length prefix from r.
func ReadWordLength(r io.Reader) (int, error) {
	var b0 [1]byte
	if _, err := io.ReadFull(r, b0[:]); err != nil {
		return 0, err
	}
	c := b0[0]
	switch {
	case (c & 0x80) == 0x00:
		return int(c), nil
	case (c & 0xc0) == 0x80:
		var rest [1]byte
		if _, err := io.ReadFull(r, rest[:]); err != nil {
			return 0, err
		}
		return (int(c&^0xc0) << 8) | int(rest[0]), nil
	case (c & 0xe0) == 0xc0:
		var rest [2]byte
		if _, err := io.ReadFull(r, rest[:]); err != nil {
			return 0, err
		}
		return (int(c&^0xe0) << 16) | (int(rest[0]) << 8) | int(rest[1]), nil
	case (c & 0xf0) == 0xe0:
		var rest [3]byte
		if _, err := io.ReadFull(r, rest[:]); err != nil {
			return 0, err
		}
		return (int(c&^0xf0) << 24) | (int(rest[0]) << 16) | (int(rest[1]) << 8) | int(rest[2]), nil
	case c == 0xf0:
		var rest [4]byte
		if _, err := io.ReadFull(r, rest[:]); err != nil {
			return 0, err
		}
		return int(binary.BigEndian.Uint32(rest[:])), nil
	default:
		return 0, fmt.Errorf("invalid RouterOS length byte: 0x%02x", c)
	}
}

// ReadSentence reads words from r until a zero-length word terminates a non-empty sentence.
func ReadSentence(r io.Reader) (Sentence, error) {
	var words []string
	for {
		n, err := ReadWordLength(r)
		if err != nil {
			return Sentence{}, err
		}
		if n == 0 {
			if len(words) == 0 {
				continue
			}
			return ParseWords(words), nil
		}
		if n > 16*1024*1024 {
			return Sentence{}, fmt.Errorf("RouterOS word too large: %d bytes", n)
		}
		buf := make([]byte, n)
		if _, err := io.ReadFull(r, buf); err != nil {
			return Sentence{}, err
		}
		words = append(words, string(buf))
	}
}

// ParseWords converts raw sentence words into a structured Sentence.
func ParseWords(words []string) Sentence {
	s := Sentence{
		Attrs: make(map[string]string, len(words)),
	}
	if len(words) == 0 {
		return s
	}
	s.Type = words[0]
	for _, w := range words[1:] {
		if strings.HasPrefix(w, "=") {
			rest := w[1:]
			if idx := strings.IndexByte(rest, '='); idx >= 0 {
				s.Attrs[rest[:idx]] = rest[idx+1:]
			} else {
				s.Attrs[rest] = ""
			}
		} else if strings.HasPrefix(w, ".tag=") {
			s.Attrs[".tag"] = w[5:]
		}
	}
	return s
}

// ComputeLegacyMD5Response computes pre-6.43 RouterOS challenge response ("00" + hex(md5(\x00 + pass + challenge))).
func ComputeLegacyMD5Response(password, challengeHex string) (string, error) {
	chal, err := hex.DecodeString(strings.TrimSpace(challengeHex))
	if err != nil {
		return "", err
	}
	h := md5.New()
	h.Write([]byte{0x00})
	h.Write([]byte(password))
	h.Write(chal)
	return "00" + hex.EncodeToString(h.Sum(nil)), nil
}

func ParseBool(v string) bool {
	s := strings.ToLower(strings.TrimSpace(v))
	return s == "true" || s == "yes" || s == "1"
}

var numRe = regexp.MustCompile(`-?\d+(\.\d+)?`)

func ParseFloat(v string, fallback float64) float64 {
	m := numRe.FindString(v)
	if m == "" {
		return fallback
	}
	f, err := strconv.ParseFloat(m, 64)
	if err != nil {
		return fallback
	}
	return f
}

func ParseInt64(v string, fallback int64) int64 {
	m := numRe.FindString(v)
	if m == "" {
		return fallback
	}
	if i, err := strconv.ParseInt(m, 10, 64); err == nil {
		return i
	}
	if f, err := strconv.ParseFloat(m, 64); err == nil {
		return int64(f)
	}
	return fallback
}

var uptimePartRe = regexp.MustCompile(`(\d+)([wdhms])`)

// ParseUptimeSeconds converts RouterOS uptime strings (e.g. "2w3d14h5m10s" or "12:30:05") into seconds.
func ParseUptimeSeconds(raw string) int64 {
	s := strings.TrimSpace(strings.ToLower(raw))
	if s == "" {
		return 0
	}
	var total int64
	matches := uptimePartRe.FindAllStringSubmatch(s, -1)
	for _, m := range matches {
		n, _ := strconv.ParseInt(m[1], 10, 64)
		switch m[2] {
		case "w":
			total += n * 7 * 86400
		case "d":
			total += n * 86400
		case "h":
			total += n * 3600
		case "m":
			total += n * 60
		case "s":
			total += n
		}
	}
	if idx := strings.IndexByte(s, ':'); idx > 0 {
		// Handle optional trailing HH:MM:SS or DdHH:MM:SS
		colonPart := s
		if dIdx := strings.LastIndexAny(s, "wd"); dIdx >= 0 && dIdx+1 < len(s) {
			colonPart = s[dIdx+1:]
		}
		parts := strings.Split(colonPart, ":")
		if len(parts) == 3 && len(matches) == 0 {
			h, _ := strconv.ParseInt(parts[0], 10, 64)
			m, _ := strconv.ParseInt(parts[1], 10, 64)
			sec, _ := strconv.ParseInt(parts[2], 10, 64)
			total += h*3600 + m*60 + sec
		}
	}
	return total
}
