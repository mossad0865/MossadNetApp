package firebase

import (
	"bytes"
	"context"
	"crypto"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

type AuthOptions struct {
	Mode               string // "admin_login" | "service_account"
	ProjectID          string
	APIKey             string
	DatabaseID         string
	AdminEmail         string
	AdminPassword      string
	RefreshToken       string
	ServiceAccountJSON string
	OnRefreshToken     func(newRefreshToken string)
}

type Client struct {
	mu          sync.Mutex
	opts        AuthOptions
	httpClient  *http.Client
	bearerToken string
	userUID     string
	userEmail   string
	expiresAt   time.Time
}

type Doc struct {
	ID         string
	Name       string
	Fields     map[string]any
	RawFields  map[string]any
	UpdateTime string
}

type CommitOp struct {
	Collection       string
	DocID            string
	IsPatch          bool // false = full document replace; true = partial update with updateMask
	Fields           map[string]any
	DeleteFields     []string
	ServerTimeFields []string
}

func NewClient(opts AuthOptions) *Client {
	if strings.TrimSpace(opts.DatabaseID) == "" {
		opts.DatabaseID = "(default)"
	}
	return &Client{
		opts: opts,
		httpClient: &http.Client{
			Timeout: 20 * time.Second,
		},
	}
}

func (c *Client) docPrefix() string {
	return fmt.Sprintf("projects/%s/databases/%s/documents", c.opts.ProjectID, c.opts.DatabaseID)
}

func (c *Client) baseURL() string {
	dbEscaped := url.PathEscape(c.opts.DatabaseID)
	return fmt.Sprintf("https://firestore.googleapis.com/v1/projects/%s/databases/%s/documents",
		url.PathEscape(c.opts.ProjectID), dbEscaped)
}

// Authenticate ensures a valid Bearer token is available and returns the authenticated email/UID.
func (c *Client) Authenticate(ctx context.Context) (email string, uid string, err error) {
	tok, err := c.getToken(ctx, false)
	if err != nil || tok == "" {
		return "", "", err
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.userEmail, c.userUID, nil
}

func (c *Client) getToken(ctx context.Context, forceRefresh bool) (string, error) {
	c.mu.Lock()
	defer c.mu.Unlock()

	if !forceRefresh && c.bearerToken != "" && time.Now().Before(c.expiresAt.Add(-90*time.Second)) {
		return c.bearerToken, nil
	}

	if c.opts.Mode == "service_account" {
		tok, exp, saEmail, err := c.mintServiceAccountToken(ctx)
		if err != nil {
			return "", err
		}
		c.bearerToken = tok
		c.expiresAt = exp
		c.userEmail = saEmail
		c.userUID = "service-account"
		return tok, nil
	}

	// Mode 1: Admin Email/Password + Refresh Token
	if strings.TrimSpace(c.opts.RefreshToken) != "" {
		if tok, newRef, uid, exp, err := c.exchangeRefreshToken(ctx, c.opts.RefreshToken); err == nil {
			c.bearerToken = tok
			c.expiresAt = exp
			c.userUID = uid
			if c.userEmail == "" {
				c.userEmail = c.opts.AdminEmail
			}
			if newRef != "" && newRef != c.opts.RefreshToken {
				c.opts.RefreshToken = newRef
				if c.opts.OnRefreshToken != nil {
					go c.opts.OnRefreshToken(newRef)
				}
			}
			return tok, nil
		}
	}

	if strings.TrimSpace(c.opts.AdminEmail) == "" || strings.TrimSpace(c.opts.AdminPassword) == "" {
		return "", errors.New("بيانات تسجيل دخول حساب الأدمن في Firebase غير مكتملة")
	}

	tok, refTok, uid, mail, exp, err := c.signInWithPassword(ctx, c.opts.AdminEmail, c.opts.AdminPassword)
	if err != nil {
		return "", err
	}
	c.bearerToken = tok
	c.expiresAt = exp
	c.userUID = uid
	c.userEmail = mail
	if refTok != "" && refTok != c.opts.RefreshToken {
		c.opts.RefreshToken = refTok
		if c.opts.OnRefreshToken != nil {
			go c.opts.OnRefreshToken(refTok)
		}
	}
	return tok, nil
}

func (c *Client) signInWithPassword(ctx context.Context, email, password string) (idTok, refreshTok, uid, outEmail string, exp time.Time, err error) {
	endpoint := "https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=" + url.QueryEscape(c.opts.APIKey)
	body, _ := json.Marshal(map[string]any{
		"email":             strings.TrimSpace(email),
		"password":          password,
		"returnSecureToken": true,
	})
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(body))
	if err != nil {
		return "", "", "", "", time.Time{}, err
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := c.httpClient.Do(req)
	if err != nil {
		return "", "", "", "", time.Time{}, fmt.Errorf("تعذر الاتصال بخدمة Firebase Auth: %w", err)
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))

	if resp.StatusCode != http.StatusOK {
		return "", "", "", "", time.Time{}, fmt.Errorf("فشل تسجيل الدخول إلى Firebase (%d): %s", resp.StatusCode, extractFirebaseError(raw))
	}
	var parsed struct {
		IDToken      string `json:"idToken"`
		RefreshToken string `json:"refreshToken"`
		LocalID      string `json:"localId"`
		Email        string `json:"email"`
		ExpiresIn    string `json:"expiresIn"`
	}
	if err := json.Unmarshal(raw, &parsed); err != nil {
		return "", "", "", "", time.Time{}, err
	}
	sec, _ := strconv.Atoi(parsed.ExpiresIn)
	if sec <= 0 {
		sec = 3600
	}
	return parsed.IDToken, parsed.RefreshToken, parsed.LocalID, parsed.Email, time.Now().Add(time.Duration(sec) * time.Second), nil
}

func (c *Client) exchangeRefreshToken(ctx context.Context, refreshTok string) (idTok, newRef, uid string, exp time.Time, err error) {
	endpoint := "https://securetoken.googleapis.com/v1/token?key=" + url.QueryEscape(c.opts.APIKey)
	form := url.Values{
		"grant_type":    {"refresh_token"},
		"refresh_token": {refreshTok},
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, strings.NewReader(form.Encode()))
	if err != nil {
		return "", "", "", time.Time{}, err
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	resp, err := c.httpClient.Do(req)
	if err != nil {
		return "", "", "", time.Time{}, err
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if resp.StatusCode != http.StatusOK {
		return "", "", "", time.Time{}, fmt.Errorf("refresh token failed: %d", resp.StatusCode)
	}
	var parsed struct {
		IDToken      string `json:"id_token"`
		RefreshToken string `json:"refresh_token"`
		UserID       string `json:"user_id"`
		ExpiresIn    string `json:"expires_in"`
	}
	if err := json.Unmarshal(raw, &parsed); err != nil {
		return "", "", "", time.Time{}, err
	}
	sec, _ := strconv.Atoi(parsed.ExpiresIn)
	if sec <= 0 {
		sec = 3600
	}
	return parsed.IDToken, parsed.RefreshToken, parsed.UserID, time.Now().Add(time.Duration(sec) * time.Second), nil
}

func (c *Client) mintServiceAccountToken(ctx context.Context) (string, time.Time, string, error) {
	var sa struct {
		ClientEmail string `json:"client_email"`
		PrivateKey  string `json:"private_key"`
		TokenURI    string `json:"token_uri"`
	}
	if err := json.Unmarshal([]byte(c.opts.ServiceAccountJSON), &sa); err != nil {
		return "", time.Time{}, "", fmt.Errorf("ملف Service Account JSON غير صالح: %w", err)
	}
	if sa.ClientEmail == "" || sa.PrivateKey == "" {
		return "", time.Time{}, "", errors.New("ملف Service Account يفتقد client_email أو private_key")
	}
	tokenURI := sa.TokenURI
	if tokenURI == "" {
		tokenURI = "https://oauth2.googleapis.com/token"
	}

	block, _ := pem.Decode([]byte(sa.PrivateKey))
	if block == nil {
		return "", time.Time{}, "", errors.New("تعذر قراءة مفتاح PEM في Service Account")
	}
	var rsaKey *rsa.PrivateKey
	if k, err := x509.ParsePKCS8PrivateKey(block.Bytes); err == nil {
		var ok bool
		rsaKey, ok = k.(*rsa.PrivateKey)
		if !ok {
			return "", time.Time{}, "", errors.New("مفتاح Service Account ليس RSA")
		}
	} else if k1, err1 := x509.ParsePKCS1PrivateKey(block.Bytes); err1 == nil {
		rsaKey = k1
	} else {
		return "", time.Time{}, "", fmt.Errorf("تعذر فك مفتاح RSA: %w", err)
	}

	now := time.Now().Unix()
	hdrB64 := base64.RawURLEncoding.EncodeToString([]byte(`{"alg":"RS256","typ":"JWT"}`))
	claimsJSON, _ := json.Marshal(map[string]any{
		"iss":   sa.ClientEmail,
		"scope": "https://www.googleapis.com/auth/datastore https://www.googleapis.com/auth/userinfo.email",
		"aud":   tokenURI,
		"iat":   now,
		"exp":   now + 3600,
	})
	claimsB64 := base64.RawURLEncoding.EncodeToString(claimsJSON)
	signingInput := hdrB64 + "." + claimsB64
	digest := sha256.Sum256([]byte(signingInput))
	sig, err := rsa.SignPKCS1v15(rand.Reader, rsaKey, crypto.SHA256, digest[:])
	if err != nil {
		return "", time.Time{}, "", err
	}
	jwt := signingInput + "." + base64.RawURLEncoding.EncodeToString(sig)

	form := url.Values{
		"grant_type": {"urn:ietf:params:oauth:grant-type:jwt-bearer"},
		"assertion":  {jwt},
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, tokenURI, strings.NewReader(form.Encode()))
	if err != nil {
		return "", time.Time{}, "", err
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	resp, err := c.httpClient.Do(req)
	if err != nil {
		return "", time.Time{}, "", err
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if resp.StatusCode != http.StatusOK {
		return "", time.Time{}, "", fmt.Errorf("فشل استخراج توكن Service Account (%d): %s", resp.StatusCode, string(raw))
	}
	var tokResp struct {
		AccessToken string `json:"access_token"`
		ExpiresIn   int    `json:"expires_in"`
	}
	if err := json.Unmarshal(raw, &tokResp); err != nil {
		return "", time.Time{}, "", err
	}
	if tokResp.ExpiresIn <= 0 {
		tokResp.ExpiresIn = 3600
	}
	return tokResp.AccessToken, time.Now().Add(time.Duration(tokResp.ExpiresIn) * time.Second), sa.ClientEmail, nil
}

func (c *Client) doAuthedJSON(ctx context.Context, method, fullURL string, payload any) (int, []byte, error) {
	tok, err := c.getToken(ctx, false)
	if err != nil {
		return 0, nil, err
	}
	var bodyBytes []byte
	if payload != nil {
		bodyBytes, err = json.Marshal(payload)
		if err != nil {
			return 0, nil, err
		}
	}

	doOnce := func(bearer string) (int, []byte, error) {
		var bodyReader io.Reader
		if bodyBytes != nil {
			bodyReader = bytes.NewReader(bodyBytes)
		}
		req, err := http.NewRequestWithContext(ctx, method, fullURL, bodyReader)
		if err != nil {
			return 0, nil, err
		}
		req.Header.Set("Authorization", "Bearer "+bearer)
		if bodyBytes != nil {
			req.Header.Set("Content-Type", "application/json")
		}
		resp, err := c.httpClient.Do(req)
		if err != nil {
			return 0, nil, err
		}
		defer resp.Body.Close()
		raw, err := io.ReadAll(io.LimitReader(resp.Body, 8<<20))
		return resp.StatusCode, raw, err
	}

	code, raw, err := doOnce(tok)
	if err != nil {
		return 0, nil, err
	}
	if code == http.StatusUnauthorized {
		if freshTok, refErr := c.getToken(ctx, true); refErr == nil {
			return doOnce(freshTok)
		}
	}
	return code, raw, nil
}

// GetDocument fetches a single Firestore document; returns exists=false, err=nil on 404.
func (c *Client) GetDocument(ctx context.Context, collection, docID string) (Doc, bool, error) {
	u := fmt.Sprintf("%s/%s/%s", c.baseURL(), url.PathEscape(collection), url.PathEscape(docID))
	code, raw, err := c.doAuthedJSON(ctx, http.MethodGet, u, nil)
	if err != nil {
		return Doc{}, false, err
	}
	if code == http.StatusNotFound {
		return Doc{}, false, nil
	}
	if code >= 300 {
		return Doc{}, false, fmt.Errorf("Firestore GET %s/%s (%d): %s", collection, docID, code, extractFirebaseError(raw))
	}
	d, err := parseRawFirestoreDoc(raw)
	return d, err == nil, err
}

// ListDocuments lists up to maxDocs from a top-level collection.
func (c *Client) ListDocuments(ctx context.Context, collection string, maxDocs int) ([]Doc, error) {
	if maxDocs <= 0 {
		maxDocs = 500
	}
	var out []Doc
	pageTok := ""
	for len(out) < maxDocs {
		pageSize := 300
		if rem := maxDocs - len(out); rem < pageSize {
			pageSize = rem
		}
		u := fmt.Sprintf("%s/%s?pageSize=%d", c.baseURL(), url.PathEscape(collection), pageSize)
		if pageTok != "" {
			u += "&pageToken=" + url.QueryEscape(pageTok)
		}
		code, raw, err := c.doAuthedJSON(ctx, http.MethodGet, u, nil)
		if err != nil {
			return out, err
		}
		if code >= 300 {
			return out, fmt.Errorf("Firestore LIST %s (%d): %s", collection, code, extractFirebaseError(raw))
		}
		var parsed struct {
			Documents     []json.RawMessage `json:"documents"`
			NextPageToken string            `json:"nextPageToken"`
		}
		if err := json.Unmarshal(raw, &parsed); err != nil {
			return out, err
		}
		for _, item := range parsed.Documents {
			if d, err := parseRawFirestoreDoc(item); err == nil {
				out = append(out, d)
			}
		}
		if parsed.NextPageToken == "" || len(parsed.Documents) == 0 {
			break
		}
		pageTok = parsed.NextPageToken
	}
	return out, nil
}

// QueryFieldIn runs a structured query: WHERE field IN values LIMIT limit.
func (c *Client) QueryFieldIn(ctx context.Context, collection, field string, values []string, limit int) ([]Doc, error) {
	if limit <= 0 {
		limit = 20
	}
	arrVals := make([]any, 0, len(values))
	for _, v := range values {
		arrVals = append(arrVals, encodeValue(v))
	}
	var whereClause map[string]any
	if len(values) == 1 {
		whereClause = map[string]any{
			"fieldFilter": map[string]any{
				"field": map[string]any{"fieldPath": field},
				"op":    "EQUAL",
				"value": encodeValue(values[0]),
			},
		}
	} else {
		whereClause = map[string]any{
			"fieldFilter": map[string]any{
				"field": map[string]any{"fieldPath": field},
				"op":    "IN",
				"value": map[string]any{"arrayValue": map[string]any{"values": arrVals}},
			},
		}
	}
	payload := map[string]any{
		"structuredQuery": map[string]any{
			"from":  []map[string]any{{"collectionId": collection}},
			"where": whereClause,
			"limit": limit,
		},
	}
	u := c.baseURL() + ":runQuery"
	code, raw, err := c.doAuthedJSON(ctx, http.MethodPost, u, payload)
	if err != nil {
		return nil, err
	}
	if code >= 300 {
		return nil, fmt.Errorf("Firestore QUERY %s (%d): %s", collection, code, extractFirebaseError(raw))
	}
	var rows []struct {
		Document json.RawMessage `json:"document"`
	}
	if err := json.Unmarshal(raw, &rows); err != nil {
		return nil, err
	}
	var out []Doc
	for _, r := range rows {
		if len(r.Document) == 0 || string(r.Document) == "null" {
			continue
		}
		if d, err := parseRawFirestoreDoc(r.Document); err == nil && d.ID != "" {
			out = append(out, d)
		}
	}
	return out, nil
}

// CommitWrites executes batch writes in chunks of 350 with atomic REQUEST_TIME server transforms.
func (c *Client) CommitWrites(ctx context.Context, ops []CommitOp) error {
	if len(ops) == 0 {
		return nil
	}
	const chunkSize = 350
	for start := 0; start < len(ops); start += chunkSize {
		end := start + chunkSize
		if end > len(ops) {
			end = len(ops)
		}
		writes := make([]map[string]any, 0, end-start)
		for _, op := range ops[start:end] {
			docName := fmt.Sprintf("%s/%s/%s", c.docPrefix(), op.Collection, op.DocID)
			serverSet := make(map[string]bool, len(op.ServerTimeFields))
			for _, sf := range op.ServerTimeFields {
				serverSet[sf] = true
			}

			encodedFields := make(map[string]any, len(op.Fields))
			var maskPaths []string
			for k, v := range op.Fields {
				if serverSet[k] {
					continue
				}
				encodedFields[k] = encodeValue(v)
				if op.IsPatch {
					maskPaths = append(maskPaths, k)
				}
			}
			if op.IsPatch {
				for _, df := range op.DeleteFields {
					if !serverSet[df] {
						maskPaths = append(maskPaths, df)
					}
				}
				sort.Strings(maskPaths)
			}

			w := map[string]any{
				"update": map[string]any{
					"name":   docName,
					"fields": encodedFields,
				},
			}
			if op.IsPatch {
				w["updateMask"] = map[string]any{"fieldPaths": maskPaths}
			}
			if len(op.ServerTimeFields) > 0 {
				transforms := make([]map[string]any, 0, len(op.ServerTimeFields))
				for _, sf := range op.ServerTimeFields {
					transforms = append(transforms, map[string]any{
						"fieldPath":        sf,
						"setToServerValue": "REQUEST_TIME",
					})
				}
				w["updateTransforms"] = transforms
			}
			writes = append(writes, w)
		}

		u := c.baseURL() + ":commit"
		code, raw, err := c.doAuthedJSON(ctx, http.MethodPost, u, map[string]any{"writes": writes})
		if err != nil {
			return err
		}
		if code >= 300 {
			return fmt.Errorf("Firestore COMMIT (%d): %s", code, extractFirebaseError(raw))
		}
	}
	return nil
}

// --- Firestore REST Value Encoding & Decoding ---

func encodeValue(v any) map[string]any {
	if v == nil {
		return map[string]any{"nullValue": nil}
	}
	switch val := v.(type) {
	case bool:
		return map[string]any{"booleanValue": val}
	case string:
		return map[string]any{"stringValue": val}
	case int:
		return map[string]any{"integerValue": strconv.Itoa(val)}
	case int64:
		return map[string]any{"integerValue": strconv.FormatInt(val, 10)}
	case float64:
		return map[string]any{"doubleValue": val}
	case *float64:
		if val == nil {
			return map[string]any{"nullValue": nil}
		}
		return map[string]any{"doubleValue": *val}
	case time.Time:
		return map[string]any{"timestampValue": val.UTC().Format(time.RFC3339Nano)}
	case []any:
		arr := make([]map[string]any, 0, len(val))
		for _, item := range val {
			arr = append(arr, encodeValue(item))
		}
		return map[string]any{"arrayValue": map[string]any{"values": arr}}
	case map[string]any:
		m := make(map[string]any, len(val))
		for k, item := range val {
			m[k] = encodeValue(item)
		}
		return map[string]any{"mapValue": map[string]any{"fields": m}}
	default:
		return map[string]any{"stringValue": fmt.Sprintf("%v", val)}
	}
}

func decodeValue(raw map[string]any) any {
	if _, ok := raw["nullValue"]; ok {
		return nil
	}
	if b, ok := raw["booleanValue"].(bool); ok {
		return b
	}
	if s, ok := raw["stringValue"].(string); ok {
		return s
	}
	if ts, ok := raw["timestampValue"].(string); ok {
		return ts
	}
	if iv, ok := raw["integerValue"].(string); ok {
		if n, err := strconv.ParseInt(iv, 10, 64); err == nil {
			return n
		}
	}
	if dv, ok := raw["doubleValue"].(float64); ok {
		return dv
	}
	if mv, ok := raw["mapValue"].(map[string]any); ok {
		out := make(map[string]any)
		if flds, ok := mv["fields"].(map[string]any); ok {
			for k, sub := range flds {
				if subMap, ok := sub.(map[string]any); ok {
					out[k] = decodeValue(subMap)
				}
			}
		}
		return out
	}
	if av, ok := raw["arrayValue"].(map[string]any); ok {
		var out []any
		if vals, ok := av["values"].([]any); ok {
			for _, sub := range vals {
				if subMap, ok := sub.(map[string]any); ok {
					out = append(out, decodeValue(subMap))
				}
			}
		}
		return out
	}
	return nil
}

func parseRawFirestoreDoc(raw []byte) (Doc, error) {
	var parsed struct {
		Name       string                    `json:"name"`
		Fields     map[string]map[string]any `json:"fields"`
		UpdateTime string                    `json:"updateTime"`
	}
	if err := json.Unmarshal(raw, &parsed); err != nil {
		return Doc{}, err
	}
	id := ""
	if idx := strings.LastIndexByte(parsed.Name, '/'); idx >= 0 && idx+1 < len(parsed.Name) {
		id = parsed.Name[idx+1:]
	}
	fields := make(map[string]any, len(parsed.Fields))
	rawFields := make(map[string]any, len(parsed.Fields))
	for k, v := range parsed.Fields {
		fields[k] = decodeValue(v)
		rawFields[k] = v
	}
	return Doc{
		ID:         id,
		Name:       parsed.Name,
		Fields:     fields,
		RawFields:  rawFields,
		UpdateTime: parsed.UpdateTime,
	}, nil
}

func extractFirebaseError(raw []byte) string {
	var single struct {
		Error struct {
			Message string `json:"message"`
		} `json:"error"`
	}
	if json.Unmarshal(raw, &single) == nil && single.Error.Message != "" {
		return translateAuthMessage(single.Error.Message)
	}
	var list []struct {
		Error struct {
			Message string `json:"message"`
		} `json:"error"`
	}
	if json.Unmarshal(raw, &list) == nil && len(list) > 0 && list[0].Error.Message != "" {
		return translateAuthMessage(list[0].Error.Message)
	}
	s := strings.TrimSpace(string(raw))
	if len(s) > 220 {
		s = s[:220]
	}
	return s
}

func translateAuthMessage(msg string) string {
	switch {
	case strings.Contains(msg, "INVALID_LOGIN_CREDENTIALS"), strings.Contains(msg, "INVALID_PASSWORD"):
		return "البريد الإلكتروني أو كلمة المرور لحساب الأدمن غير صحيحة"
	case strings.Contains(msg, "EMAIL_NOT_FOUND"):
		return "البريد الإلكتروني غير مسجل في Firebase"
	case strings.Contains(msg, "TOO_MANY_ATTEMPTS"):
		return "تم حظر المحاولات مؤقتاً لكثرة المحاولات الخاطئة، انتظر قليلاً"
	default:
		return msg
	}
}
