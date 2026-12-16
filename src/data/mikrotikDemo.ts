export type MikrotikProtocolMode = 'api' | 'api-ssl' | 'rest-http' | 'rest-https';

export interface MikrotikFullSnapshot {
  fetchedAt: string;
  protocol: MikrotikProtocolMode;
  host: string;
  identity: string;
  resource: {
    version: string;
    boardName: string;
    architecture: string;
    cpu: string;
    cpuCount: number;
    cpuLoad: number;
    freeMemory: number;
    totalMemory: number;
    memPct: number;
    freeHddSpace: number;
    totalHddSpace: number;
    uptime: string;
  };
  routerboard: {
    model: string;
    serialNumber: string;
    firmwareType: string;
    currentFirmware: string;
  };
  health: Array<{ name: string; value: string; type: string }>;
  leds: Array<{ id: string; leds: string; type: string; interfaceName: string; disabled: boolean }>;
  interfaces: Array<{
    id: string;
    name: string;
    type: string;
    macAddress: string;
    running: boolean;
    disabled: boolean;
    rxBytes: number;
    txBytes: number;
    rxBps: number;
    txBps: number;
    linkDowns: number;
    comment: string;
  }>;
  ipAddresses: Array<{
    id: string;
    address: string;
    network: string;
    interfaceName: string;
    disabled: boolean;
    comment: string;
  }>;
  pppActive: Array<{
    id: string;
    name: string;
    service: string;
    callerId: string;
    address: string;
    uptime: string;
    encoding: string;
  }>;
  pppSecrets: Array<{
    id: string;
    name: string;
    service: string;
    profile: string;
    localAddress: string;
    remoteAddress: string;
    disabled: boolean;
    comment: string;
    lastLoggedOut: string;
  }>;
  pppProfiles: string[];
  hotspotActive: Array<{
    id: string;
    user: string;
    address: string;
    macAddress: string;
    server: string;
    uptime: string;
    bytesIn: number;
    bytesOut: number;
  }>;
  hotspotUsers: Array<{
    id: string;
    name: string;
    profile: string;
    server: string;
    uptime: string;
    bytesIn: number;
    bytesOut: number;
    disabled: boolean;
    comment: string;
  }>;
  hotspotProfiles: string[];
  wireless: Array<{
    id: string;
    interfaceName: string;
    macAddress: string;
    signalDbm: number | null;
    txRate: string;
    rxRate: string;
    ccq: number | null;
    uptime: string;
    comment: string;
  }>;
  dhcpLeases: Array<{
    id: string;
    address: string;
    macAddress: string;
    hostName: string;
    server: string;
    status: string;
    dynamic: boolean;
    disabled: boolean;
    expiresAfter: string;
    comment: string;
  }>;
  queues: Array<{
    id: string;
    name: string;
    target: string;
    maxLimit: string;
    bytes: string;
    rate: string;
    disabled: boolean;
    comment: string;
  }>;
  logs: Array<{
    id: string;
    time: string;
    topics: string;
    message: string;
  }>;
}

export interface UserManUser {
  id: string;
  name: string;
  password: string;
  firstName?: string;
  lastName?: string;
  fullName?: string;
  phone?: string;
  email?: string;
  location?: string;
  group: string;
  profile: string;
  sharedUsers: number;
  disabled: boolean;
  uptimeUsed: string;
  downloadUsed: number;
  uploadUsed: number;
  downloadLimit?: number;
  uploadLimit?: number;
  transferLimit?: number;
  uptimeLimit?: string;
  rateLimit?: string;
  endTime?: string;
  comment: string;
  state: 'active' | 'disabled' | 'expired';
}

export interface UserManProfile {
  id: string;
  name: string;
  nameForUsers: string;
  validity: string;
  price: number;
  startsWhen: string;
  rateLimit: string;
  overrideSharedUsers: string;
  limitationName?: string;
  downloadLimit?: number;
  uploadLimit?: number;
  transferLimit?: number;
  uptimeLimit?: string;
}

export interface UserManLimitation {
  id: string;
  name: string;
  owner?: string;
  downloadLimit: number;
  uploadLimit: number;
  transferLimit: number;
  uptimeLimit: string;
  rateLimitRx: string;
  rateLimitTx: string;
  groupName?: string;
  resetCountersInterval?: string;
}

export interface UserManUserProfile {
  id: string;
  user: string;
  profile: string;
  state: string;
  endTime: string;
}

export interface UserManSession {
  id: string;
  user: string;
  nasIp: string;
  callingStationId: string;
  framedIp: string;
  uptime: string;
  download: number;
  upload: number;
  started: string;
  ended: string;
  active: boolean;
}

export interface UserManRouter {
  id: string;
  name: string;
  address: string;
  coaPort: number;
  disabled: boolean;
}

export interface UserManSnapshot {
  fetchedAt: string;
  url: string;
  version: 'v7' | 'v6';
  webReachable: boolean;
  users: UserManUser[];
  profiles: UserManProfile[];
  limitations?: UserManLimitation[];
  userProfiles?: UserManUserProfile[];
  sessions: UserManSession[];
  routers: UserManRouter[];
}

export function createDemoMikrotikSnapshot(host = 'core-main.sn.mynetname.net'): MikrotikFullSnapshot {
  return {
    fetchedAt: new Date().toISOString(),
    protocol: 'api',
    host,
    identity: 'CCR2116-Core-Main',
    resource: {
      version: '7.15.3 (stable)',
      boardName: 'CCR2116-12G-4S+',
      architecture: 'arm64',
      cpu: 'AL73400',
      cpuCount: 16,
      cpuLoad: 27,
      freeMemory: 11_420_000_000,
      totalMemory: 16_106_127_360,
      memPct: 29.1,
      freeHddSpace: 94_500_000,
      totalHddSpace: 134_217_728,
      uptime: '42d11h24m18s',
    },
    routerboard: {
      model: 'CCR2116-12G-4S+',
      serialNumber: 'HEF08921X4A',
      firmwareType: 'al64',
      currentFirmware: '7.15.3',
    },
    health: [
      { name: 'cpu-temperature', value: '46', type: 'C' },
      { name: 'board-temperature1', value: '39', type: 'C' },
      { name: 'psu1-state', value: 'ok', type: '' },
      { name: 'psu2-state', value: 'ok', type: '' },
      { name: 'fan1-speed', value: '4120', type: 'RPM' },
      { name: 'fan2-speed', value: '4080', type: 'RPM' },
    ],
    leds: [
      { id: '*1', leds: 'user-led', type: 'interface-activity', interfaceName: 'sfp-sfpplus1-WAN', disabled: false },
      { id: '*2', leds: 'sfp1-led', type: 'interface-status', interfaceName: 'sfp-sfpplus1-WAN', disabled: false },
      { id: '*3', leds: 'sfp2-led', type: 'interface-status', interfaceName: 'sfp-sfpplus2-Towers', disabled: false },
      { id: '*4', leds: 'fault-led', type: 'off', interfaceName: '', disabled: false },
    ],
    interfaces: [
      {
        id: '*1',
        name: 'sfp-sfpplus1-WAN',
        type: 'ether',
        macAddress: '48:A9:8A:11:01:01',
        running: true,
        disabled: false,
        rxBytes: 84_215_900_120_000,
        txBytes: 18_420_110_400_000,
        rxBps: 742_500_000,
        txBps: 196_400_000,
        linkDowns: 1,
        comment: 'خط الفايبر الرئيسي 10G',
      },
      {
        id: '*2',
        name: 'sfp-sfpplus2-Towers',
        type: 'ether',
        macAddress: '48:A9:8A:11:01:02',
        running: true,
        disabled: false,
        rxBytes: 18_110_200_000_000,
        txBytes: 82_900_400_000_000,
        rxBps: 188_000_000,
        txBps: 718_200_000,
        linkDowns: 0,
        comment: 'توزيع الأبراج والسيكتورات',
      },
      {
        id: '*3',
        name: 'ether1-Backup-WAN',
        type: 'ether',
        macAddress: '48:A9:8A:11:01:03',
        running: true,
        disabled: false,
        rxBytes: 1_940_000_000_000,
        txBytes: 420_000_000_000,
        rxBps: 14_200_000,
        txBps: 4_100_000,
        linkDowns: 2,
        comment: 'خط احتياطي',
      },
      {
        id: '*4',
        name: 'bridge-hotspot',
        type: 'bridge',
        macAddress: '48:A9:8A:11:01:AA',
        running: true,
        disabled: false,
        rxBytes: 4_500_120_000_000,
        txBytes: 22_800_440_000_000,
        rxBps: 42_000_000,
        txBps: 185_000_000,
        linkDowns: 0,
        comment: 'شبكة الكروت والهوتسبوت',
      },
      {
        id: '*5',
        name: 'vlan100-pppoe',
        type: 'vlan',
        macAddress: '48:A9:8A:11:01:02',
        running: true,
        disabled: false,
        rxBytes: 12_400_000_000_000,
        txBytes: 58_300_000_000_000,
        rxBps: 135_000_000,
        txBps: 512_000_000,
        linkDowns: 0,
        comment: 'مشتركو PPPoE',
      },
      {
        id: '*6',
        name: 'ether12-MGMT',
        type: 'ether',
        macAddress: '48:A9:8A:11:01:0C',
        running: false,
        disabled: false,
        rxBytes: 12_450_000,
        txBytes: 8_910_000,
        rxBps: 0,
        txBps: 0,
        linkDowns: 0,
        comment: 'منفذ الصيانة المحلي',
      },
    ],
    ipAddresses: [
      { id: '*1', address: '197.50.10.22/30', network: '197.50.10.20', interfaceName: 'sfp-sfpplus1-WAN', disabled: false, comment: 'Public WAN' },
      { id: '*2', address: '10.10.0.1/22', network: '10.10.0.0', interfaceName: 'sfp-sfpplus2-Towers', disabled: false, comment: 'Management Subnet' },
      { id: '*3', address: '10.20.0.1/21', network: '10.20.0.0', interfaceName: 'bridge-hotspot', disabled: false, comment: 'Hotspot Pool' },
      { id: '*4', address: '172.16.100.1/22', network: '172.16.100.0', interfaceName: 'vlan100-pppoe', disabled: false, comment: 'PPPoE Gateway' },
    ],
    pppActive: [
      { id: '*A1', name: 'ahmed.nasser', service: 'pppoe', callerId: 'E4:8D:8C:11:22:33', address: '172.16.100.14', uptime: '3d06h12m', encoding: '' },
      { id: '*A2', name: 'sara.telecom', service: 'pppoe', callerId: 'C4:AD:34:44:55:66', address: '172.16.100.28', uptime: '1d14h05m', encoding: '' },
      { id: '*A3', name: 'clinic.alnoor', service: 'pppoe', callerId: '74:4D:28:77:88:99', address: '172.16.100.41', uptime: '9d02h49m', encoding: '' },
      { id: '*A4', name: 'cafe.panorama', service: 'pppoe', callerId: '2C:C8:1B:AA:BB:CC', address: '172.16.100.55', uptime: '18h41m12s', encoding: '' },
    ],
    pppSecrets: [
      { id: '*S1', name: 'ahmed.nasser', service: 'pppoe', profile: '10M-Home', localAddress: '172.16.100.1', remoteAddress: '172.16.100.14', disabled: false, comment: 'عمارة النخيل - شقة 4', lastLoggedOut: 'dec/12/2026 08:11:00' },
      { id: '*S2', name: 'sara.telecom', service: 'pppoe', profile: '25M-Business', localAddress: '172.16.100.1', remoteAddress: '172.16.100.28', disabled: false, comment: 'مكتب سارة التجاري', lastLoggedOut: 'dec/13/2026 19:22:10' },
      { id: '*S3', name: 'clinic.alnoor', service: 'pppoe', profile: '50M-VIP', localAddress: '172.16.100.1', remoteAddress: '172.16.100.41', disabled: false, comment: 'عيادة النور التخصصية', lastLoggedOut: 'dec/06/2026 03:00:12' },
      { id: '*S4', name: 'cafe.panorama', service: 'pppoe', profile: '25M-Business', localAddress: '172.16.100.1', remoteAddress: '172.16.100.55', disabled: false, comment: 'كافيه بانوراما', lastLoggedOut: 'dec/14/2026 21:04:33' },
      { id: '*S5', name: 'mostafa.elshazly', service: 'pppoe', profile: '10M-Home', localAddress: '172.16.100.1', remoteAddress: '', disabled: true, comment: 'موقوف لعدم تجديد الاشتراك', lastLoggedOut: 'dec/01/2026 12:00:00' },
    ],
    pppProfiles: ['5M-Basic', '10M-Home', '25M-Business', '50M-VIP'],
    hotspotActive: [
      { id: '*HA1', user: 'NW-8K4P2M', address: '10.20.1.44', macAddress: '9A:4B:12:CD:34:EF', server: 'hs-main', uptime: '02h18m40s', bytesIn: 245_000_000, bytesOut: 1_840_000_000 },
      { id: '*HA2', user: 'NW-3T9Q7L', address: '10.20.1.89', macAddress: '6C:21:A2:99:18:04', server: 'hs-main', uptime: '00h47m15s', bytesIn: 94_000_000, bytesOut: 610_000_000 },
    ],
    hotspotUsers: [
      { id: '*HU1', name: 'NW-8K4P2M', profile: 'Card-10GB', server: 'hs-main', uptime: '12h04m', bytesIn: 1_240_000_000, bytesOut: 6_400_000_000, disabled: false, comment: 'كارت 10 جيجا' },
      { id: '*HU2', name: 'NW-3T9Q7L', profile: 'Card-5GB', server: 'hs-main', uptime: '03h15m', bytesIn: 310_000_000, bytesOut: 1_920_000_000, disabled: false, comment: 'كارت 5 جيجا' },
      { id: '*HU3', name: 'NW-7Z2X9W', profile: 'Card-30Days', server: 'hs-main', uptime: '18d02h', bytesIn: 4_810_000_000, bytesOut: 28_500_000_000, disabled: true, comment: 'منتهي الصلاحية' },
    ],
    hotspotProfiles: ['Card-5GB', 'Card-10GB', 'Card-30Days'],
    wireless: [
      { id: '*W1', interfaceName: 'wlan1-Sector-North', macAddress: '18:E8:29:AA:10:01', signalDbm: -58, txRate: '144.4Mbps-20MHz/2S', rxRate: '130Mbps-20MHz/2S', ccq: 97, uptime: '12d04h', comment: 'برج الشمال - عميل 1' },
      { id: '*W2', interfaceName: 'wlan1-Sector-North', macAddress: '18:E8:29:AA:10:02', signalDbm: -64, txRate: '117Mbps-20MHz/2S', rxRate: '104Mbps-20MHz/2S', ccq: 93, uptime: '6d19h', comment: 'برج الشمال - عميل 2' },
      { id: '*W3', interfaceName: 'wlan2-Sector-East', macAddress: '78:8A:20:BB:22:11', signalDbm: -77, txRate: '58.5Mbps-20MHz/1S', rxRate: '52Mbps-20MHz/1S', ccq: 78, uptime: '04h12m', comment: 'إشارة ضعيفة - يحتاج توجيه' },
    ],
    dhcpLeases: [
      { id: '*L1', address: '10.10.0.15', macAddress: '74:83:C2:31:AA:10', hostName: 'Sector-North-AP1', server: 'dhcp-mgmt', status: 'bound', dynamic: false, disabled: false, expiresAfter: '', comment: 'أكسس الشمال 1' },
      { id: '*L2', address: '10.10.0.16', macAddress: '74:83:C2:31:AA:11', hostName: 'Sector-East-AP2', server: 'dhcp-mgmt', status: 'bound', dynamic: false, disabled: false, expiresAfter: '', comment: 'أكسس الشرق 2' },
      { id: '*L3', address: '10.20.1.44', macAddress: '9A:4B:12:CD:34:EF', hostName: 'iPhone-Mahmoud', server: 'dhcp-hotspot', status: 'bound', dynamic: true, disabled: false, expiresAfter: '09m42s', comment: '' },
      { id: '*L4', address: '10.20.1.89', macAddress: '6C:21:A2:99:18:04', hostName: 'Galaxy-A54', server: 'dhcp-hotspot', status: 'bound', dynamic: true, disabled: false, expiresAfter: '08m15s', comment: '' },
      { id: '*L5', address: '10.10.1.201', macAddress: 'B0:BE:76:54:21:90', hostName: 'CPE-Roof-42', server: 'dhcp-mgmt', status: 'bound', dynamic: true, disabled: false, expiresAfter: '23h10m', comment: 'راوتر عميل جديد' },
    ],
    queues: [
      { id: '*Q1', name: 'VIP-Clinic-Queue', target: '172.16.100.41/32', maxLimit: '25M/50M', bytes: '14.2GiB/128.4GiB', rate: '4.1Mbps/28.6Mbps', disabled: false, comment: 'أولوية قصوى' },
      { id: '*Q2', name: 'Cafe-Panorama', target: '172.16.100.55/32', maxLimit: '10M/25M', bytes: '8.9GiB/64.1GiB', rate: '2.2Mbps/16.4Mbps', disabled: false, comment: '' },
      { id: '*Q3', name: 'Hotspot-Global-Limit', target: '10.20.0.0/21', maxLimit: '80M/250M', bytes: '210GiB/1.4TiB', rate: '42Mbps/185Mbps', disabled: false, comment: 'حد عام للكروت' },
    ],
    logs: [
      { id: '*G1', time: '15:31:08', topics: 'pppoe,ppp,info', message: '<pppoe-ahmed.nasser>: authenticated (172.16.100.14)' },
      { id: '*G2', time: '15:29:44', topics: 'hotspot,info,debug', message: 'NW-8K4P2M (10.20.1.44): logged in' },
      { id: '*G3', time: '15:25:19', topics: 'dhcp,info', message: 'dhcp-mgmt assigned 10.10.1.201 for B0:BE:76:54:21:90' },
      { id: '*G4', time: '15:18:02', topics: 'system,info', message: 'user admin logged in via api from 197.50.10.2' },
      { id: '*G5', time: '14:52:11', topics: 'wireless,warning', message: '78:8A:20:BB:22:11@wlan2-Sector-East: weak signal -77dBm' },
    ],
  };
}

export function createDemoUserManSnapshot(url = 'https://core-main.sn.mynetname.net/userman'): UserManSnapshot {
  return {
    fetchedAt: new Date().toISOString(),
    url,
    version: 'v7',
    webReachable: true,
    users: [
      {
        id: '*UM1',
        name: 'ahmed.nasser',
        password: '••••••',
        firstName: 'أحمد',
        lastName: 'ناصر',
        fullName: 'أحمد ناصر محمود',
        phone: '01012345678',
        location: 'شارع الجمهورية — برج 4',
        group: 'PPPoE-Home',
        profile: '10M-Monthly',
        sharedUsers: 1,
        disabled: false,
        uptimeUsed: '14d06h12m',
        downloadUsed: 142_500_000_000,
        uploadUsed: 19_400_000_000,
        transferLimit: 250_000_000_000,
        uptimeLimit: '30d',
        rateLimit: '4M/10M',
        endTime: '2027-01-01 23:59:00',
        comment: 'دفع شهر ديسمبر',
        state: 'active',
      },
      {
        id: '*UM2',
        name: 'sara.telecom',
        password: '••••••',
        firstName: 'سارة',
        lastName: 'عبدالرحمن',
        fullName: 'سارة عبدالرحمن (شركة سارة)',
        phone: '01198765432',
        location: 'المنطقة الصناعية — مكتب 12',
        group: 'PPPoE-Business',
        profile: '25M-Business',
        sharedUsers: 2,
        disabled: false,
        uptimeUsed: '21d11h40m',
        downloadUsed: 388_200_000_000,
        uploadUsed: 64_100_000_000,
        transferLimit: 600_000_000_000,
        uptimeLimit: '30d',
        rateLimit: '10M/25M',
        endTime: '2026-12-25 18:00:00',
        comment: 'شركة سارة للاتصالات',
        state: 'active',
      },
      {
        id: '*UM3',
        name: 'CARD-92K4M1',
        password: '••••••',
        firstName: 'محل',
        lastName: 'النور',
        fullName: 'عميل كارت — محل النور',
        phone: '01233445566',
        location: 'الشارع الرئيسي',
        group: 'Vouchers',
        profile: 'Card-10GB-7d',
        sharedUsers: 1,
        disabled: false,
        uptimeUsed: '08h45m',
        downloadUsed: 4_820_000_000,
        uploadUsed: 610_000_000,
        transferLimit: 10_737_418_240,
        uptimeLimit: '7d',
        rateLimit: '3M/8M',
        endTime: '2026-12-22 13:12:00',
        comment: 'كارت محل النور',
        state: 'active',
      },
      {
        id: '*UM4',
        name: 'CARD-55X8P2',
        password: '••••••',
        firstName: 'كريم',
        lastName: 'سالم',
        fullName: 'كريم سالم',
        phone: '01544556677',
        location: 'الميدان الغربي',
        group: 'Vouchers',
        profile: 'Card-5GB-3d',
        sharedUsers: 1,
        disabled: true,
        uptimeUsed: '2d23h59m',
        downloadUsed: 5_368_709_120,
        uploadUsed: 490_000_000,
        transferLimit: 5_368_709_120,
        uptimeLimit: '3d',
        rateLimit: '2M/6M',
        endTime: '2026-12-14 09:00:00',
        comment: 'انتهى الرصيد',
        state: 'disabled',
      },
      {
        id: '*UM5',
        name: 'clinic.alnoor',
        password: '••••••',
        firstName: 'د. محمد',
        lastName: 'السيد',
        fullName: 'د. محمد السيد — عيادة النور',
        phone: '01099887766',
        location: 'برج الأطباء — الدور 3',
        group: 'VIP',
        profile: '50M-VIP',
        sharedUsers: 3,
        disabled: false,
        uptimeUsed: '29d04h15m',
        downloadUsed: 812_000_000_000,
        uploadUsed: 142_000_000_000,
        transferLimit: 1_500_000_000_000,
        uptimeLimit: '30d',
        rateLimit: '25M/50M',
        endTime: '2027-01-10 00:00:00',
        comment: 'خط أولوية طبية',
        state: 'active',
      },
    ],
    profiles: [
      { id: '*P1', name: '10M-Monthly', nameForUsers: 'باقة 10 ميجا شهري', validity: '30d', price: 200, startsWhen: 'assigned', rateLimit: '4M/10M', overrideSharedUsers: '1', limitationName: 'Lim-250GB-10M', transferLimit: 250_000_000_000, uptimeLimit: '30d' },
      { id: '*P2', name: '25M-Business', nameForUsers: 'باقة 25 ميجا أعمال', validity: '30d', price: 450, startsWhen: 'assigned', rateLimit: '10M/25M', overrideSharedUsers: '2', limitationName: 'Lim-600GB-25M', transferLimit: 600_000_000_000, uptimeLimit: '30d' },
      { id: '*P3', name: '50M-VIP', nameForUsers: 'باقة 50 ميجا VIP', validity: '30d', price: 850, startsWhen: 'assigned', rateLimit: '25M/50M', overrideSharedUsers: '3', limitationName: 'Lim-1.5TB-50M', transferLimit: 1_500_000_000_000, uptimeLimit: '30d' },
      { id: '*P4', name: 'Card-5GB-3d', nameForUsers: 'كارت 5 جيجا (3 أيام)', validity: '3d', price: 25, startsWhen: 'first-auth', rateLimit: '2M/6M', overrideSharedUsers: '1', limitationName: 'Lim-5GB-6M', transferLimit: 5_368_709_120, uptimeLimit: '3d' },
      { id: '*P5', name: 'Card-10GB-7d', nameForUsers: 'كارت 10 جيجا (أسبوع)', validity: '7d', price: 45, startsWhen: 'first-auth', rateLimit: '3M/8M', overrideSharedUsers: '1', limitationName: 'Lim-10GB-8M', transferLimit: 10_737_418_240, uptimeLimit: '7d' },
    ],
    limitations: [
      { id: '*L1', name: 'Lim-250GB-10M', owner: 'admin', downloadLimit: 0, uploadLimit: 0, transferLimit: 250_000_000_000, uptimeLimit: '30d', rateLimitRx: '4M', rateLimitTx: '10M', groupName: 'PPPoE-Home' },
      { id: '*L2', name: 'Lim-600GB-25M', owner: 'admin', downloadLimit: 0, uploadLimit: 0, transferLimit: 600_000_000_000, uptimeLimit: '30d', rateLimitRx: '10M', rateLimitTx: '25M', groupName: 'PPPoE-Business' },
      { id: '*L3', name: 'Lim-1.5TB-50M', owner: 'admin', downloadLimit: 0, uploadLimit: 0, transferLimit: 1_500_000_000_000, uptimeLimit: '30d', rateLimitRx: '25M', rateLimitTx: '50M', groupName: 'VIP' },
      { id: '*L4', name: 'Lim-5GB-6M', owner: 'admin', downloadLimit: 0, uploadLimit: 0, transferLimit: 5_368_709_120, uptimeLimit: '3d', rateLimitRx: '2M', rateLimitTx: '6M', groupName: 'Vouchers' },
      { id: '*L5', name: 'Lim-10GB-8M', owner: 'admin', downloadLimit: 0, uploadLimit: 0, transferLimit: 10_737_418_240, uptimeLimit: '7d', rateLimitRx: '3M', rateLimitTx: '8M', groupName: 'Vouchers' },
    ],
    userProfiles: [
      { id: '*UP1', user: 'ahmed.nasser', profile: '10M-Monthly', state: 'running-active', endTime: '2027-01-01 23:59:00' },
      { id: '*UP2', user: 'sara.telecom', profile: '25M-Business', state: 'running-active', endTime: '2026-12-25 18:00:00' },
      { id: '*UP3', user: 'CARD-92K4M1', profile: 'Card-10GB-7d', state: 'running-active', endTime: '2026-12-22 13:12:00' },
      { id: '*UP4', user: 'CARD-55X8P2', profile: 'Card-5GB-3d', state: 'used', endTime: '2026-12-14 09:00:00' },
      { id: '*UP5', user: 'clinic.alnoor', profile: '50M-VIP', state: 'running-active', endTime: '2027-01-10 00:00:00' },
    ],
    sessions: [
      { id: '*US1', user: 'ahmed.nasser', nasIp: '10.10.0.1', callingStationId: 'E4:8D:8C:11:22:33', framedIp: '172.16.100.14', uptime: '3d06h12m', download: 18_420_000_000, upload: 2_140_000_000, started: '2026-12-12 09:15:00', ended: '', active: true },
      { id: '*US2', user: 'sara.telecom', nasIp: '10.10.0.1', callingStationId: 'C4:AD:34:44:55:66', framedIp: '172.16.100.28', uptime: '1d14h05m', download: 24_900_000_000, upload: 4_810_000_000, started: '2026-12-14 01:20:00', ended: '', active: true },
      { id: '*US3', user: 'CARD-92K4M1', nasIp: '10.10.0.1', callingStationId: '9A:4B:12:CD:34:EF', framedIp: '10.20.1.44', uptime: '02h18m', download: 1_840_000_000, upload: 245_000_000, started: '2026-12-15 13:12:00', ended: '', active: true },
    ],
    routers: [
      { id: '*UR1', name: 'CCR2116-Core-Main', address: '10.10.0.1', coaPort: 3799, disabled: false },
      { id: '*UR2', name: 'RB4011-Tower-North', address: '10.10.1.1', coaPort: 3799, disabled: false },
    ],
  };
}
